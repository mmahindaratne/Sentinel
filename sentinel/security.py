"""Sessions, throttling, password + optional TOTP, recovery codes, audit chain, headers."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from functools import wraps
from urllib.parse import urlparse

import pyotp
from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken
from flask import current_app, g, jsonify, request

from . import config, db
from .kv import r

ph = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4)  # argon2id


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


def key(*parts: str) -> str:
    """Namespaced Redis key, so Sentinel can share a Redis instance with other software."""
    return "sentinel:" + ":".join(parts)


def user_agent() -> str:
    return request.headers.get("User-Agent", "")


def client_ip() -> str:
    # On Vercel the TCP peer is the platform proxy; Vercel sets this header itself and overwrites any
    # client-supplied value. Off Vercel it is spoofable, so it is ignored.
    if config.ON_VERCEL:
        raw = request.headers.get("x-vercel-forwarded-for") or request.remote_addr or ""
    else:
        raw = request.remote_addr or ""
    return raw.split(",")[0].strip()[:45]


def ip_key() -> str:
    return hmac.new((config.SECRET_KEY or "x").encode(), client_ip().encode(), hashlib.sha256).hexdigest()[:32]


def err(message, status=400, **extra):
    return jsonify({"error": message, **extra}), status


# ------------------------------------------------------------------ audit log (hash-chained)
def audit(event: str, detail: dict | None = None) -> bool:
    """Append a hash-chained row. Returns False on failure; never raises."""
    ts = db.now()
    payload = json.dumps({"ts": ts, "event": event, "ip": client_ip(), "ua": user_agent()[:200],
                          "path": request.path, "detail": detail or {}}, sort_keys=True)
    try:
        db.ensure_ready()
        with db.conn() as c:
            if db.PG:
                c.execute("SELECT pg_advisory_xact_lock(7461)")  # serialise the chain
            row = c.one("SELECT row_hash FROM sentinel_audit ORDER BY id DESC LIMIT 1")
            prev = row["row_hash"] if row else "0" * 64
            c.execute("INSERT INTO sentinel_audit (ts, event, ip, payload, prev_hash, row_hash) "
                      "VALUES (%s, %s, %s, %s, %s, %s)",
                      (ts, event, client_ip(), payload, prev, sha(prev + payload)))
        return True
    except Exception:
        current_app.logger.exception("audit write failed")
        return False


def read_audit(limit: int = 100):
    """Newest-first rows plus whether the hash chain over them is intact. Never raises."""
    rows, chain_ok = [], True
    try:
        db.ensure_ready()
        with db.conn() as c:
            fetched = c.all("SELECT payload, prev_hash, row_hash FROM sentinel_audit "
                            "ORDER BY id DESC LIMIT %s", (int(limit),))
        for i, row in enumerate(fetched):
            if sha(row["prev_hash"] + row["payload"]) != row["row_hash"]:
                chain_ok = False
            if i + 1 < len(fetched) and fetched[i + 1]["row_hash"] != row["prev_hash"]:
                chain_ok = False
            p = json.loads(row["payload"])
            rows.append({"ts": p["ts"][:19].replace("T", " "), "event": p["event"], "ip": p["ip"],
                         "detail": ", ".join(f"{k}={v}" for k, v in p["detail"].items())})
    except Exception:
        return [], False
    return rows, chain_ok


# ------------------------------------------------------------------ cookies, sessions, pending logins
def set_cookie(resp, name, value, max_age):
    resp.set_cookie(name, value, max_age=max_age, httponly=True, secure=not config.DEV,
                    samesite="Strict", path="/")


def clear_cookie(resp, name):
    resp.delete_cookie(name, path="/", secure=not config.DEV, httponly=True, samesite="Strict")


def create_session(needs2fa=False):
    token = secrets.token_urlsafe(32)
    data = {"csrf": secrets.token_urlsafe(32), "created": int(time.time()), "ua": sha(user_agent()),
            "needs2fa": needs2fa}
    r().set(key("sess", sha(token)), json.dumps(data), ex=config.IDLE_TTL)
    return token, data


def _loads(raw):
    if not raw:
        return None
    if isinstance(raw, dict):
        return raw
    try:
        return json.loads(raw)
    except (ValueError, TypeError):
        return None


def current_session():
    """Lazily load the session (routes that never ask for it never touch Redis)."""
    if "session" in g:
        return g.session
    g.session = None
    token = request.cookies.get(config.COOKIE, "")
    if not 20 <= len(token) <= 100:
        return None
    sid = sha(token)
    k = key("sess", sid)
    data = _loads(r().get(k))
    if not data:
        return None
    try:
        expired = time.time() - data["created"] > config.ABS_TTL
        hijack = data["ua"] != sha(user_agent())
    except (KeyError, TypeError):
        r().delete(k)
        return None
    if expired or hijack:
        r().delete(k)
        audit("session_rejected", {"reason": "expired" if expired else "fingerprint_mismatch"})
        return None
    r().expire(k, config.IDLE_TTL)
    g.sid = sid
    g.session_key = k
    g.session = data
    return data


def save_session(data):
    r().set(g.session_key, json.dumps(data), ex=config.IDLE_TTL)
    g.session = data


def create_pending():
    token = secrets.token_urlsafe(32)
    r().set(key("pre", sha(token)), json.dumps({"ua": sha(user_agent())}), ex=config.PRE_TTL)
    return token


def load_pending():
    token = request.cookies.get(config.PRE_COOKIE, "")
    if not 20 <= len(token) <= 100:
        return None
    pid = sha(token)
    k = key("pre", pid)
    data = _loads(r().get(k))
    if not data or data.get("ua") != sha(user_agent()):
        return None
    g.pid = pid
    g.pending_key = k
    return data


# ------------------------------------------------------------------ throttling
def bump(k, ttl):
    n = int(r().incr(k))
    # Re-apply the expiry if it is missing, so a function killed between incr and expire cannot leave a
    # counter (and therefore a lockout) that never expires.
    if n == 1 or r().ttl(k) == -1:
        r().expire(k, ttl)
    return n


def is_locked() -> bool:
    per_ip = int(r().get(key("rl", "ip", ip_key())) or 0)
    overall = int(r().get(key("rl", "global")) or 0)
    return per_ip >= config.MAX_FAILS_PER_IP or overall >= config.MAX_FAILS_GLOBAL


def register_failure():
    bump(key("rl", "ip", ip_key()), config.LOCK_WINDOW)
    bump(key("rl", "global"), config.LOCK_WINDOW * 4)


def clear_failures():
    r().delete(key("rl", "ip", ip_key()))


# ------------------------------------------------------------------ credentials
def check_password(candidate: str) -> bool:
    try:
        return ph.verify(config.PASSWORD_HASH, candidate)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def check_username(candidate: str) -> bool:
    return hmac.compare_digest(candidate.encode(), (config.USERNAME or "").encode())


def _fernet() -> Fernet:
    k = base64.urlsafe_b64encode(hashlib.sha256(("totp-v1:" + config.SECRET_KEY).encode()).digest())
    return Fernet(k)


def encrypt(s: str) -> str:
    return _fernet().encrypt(s.encode()).decode()


def decrypt(s: str) -> str | None:
    try:
        return _fernet().decrypt(s.encode()).decode()
    except (InvalidToken, ValueError):
        return None


def totp_counter(secret: str, code: str):
    """Return the matching 30-second step (allowing ±1) or None."""
    code = re.sub(r"\s", "", code or "")
    if not re.fullmatch(r"\d{6}", code):
        return None
    otp = pyotp.TOTP(secret)
    base_step = int(time.time() // 30)
    match = None
    for off in (-1, 0, 1):  # no early exit
        if hmac.compare_digest(otp.generate_otp(base_step + off), code):
            match = base_step + off
    return match


def claim_counter(counter: int) -> bool:
    """A TOTP step can be used once. Blocks replay."""
    return bool(r().set(key("totp", str(counter)), "1", nx=True, ex=150))


# ---- the 2FA record (optional feature) lives in sentinel_records: kind 'auth', name 'user'
def get_auth(c=None):
    if c is not None:
        return db.get_record(c, "auth", "user") or {}
    db.ensure_ready()
    with db.conn() as cx:
        return db.get_record(cx, "auth", "user") or {}


def twofa_enabled(auth=None) -> bool:
    auth = get_auth() if auth is None else auth
    return bool(auth.get("enabled") and auth.get("totp"))


def recovery_hash(code: str) -> str:
    norm = re.sub(r"[^a-z0-9]", "", code.lower())
    return hmac.new(config.SECRET_KEY.encode(), norm.encode(), hashlib.sha256).hexdigest()


def new_recovery_codes(n=8):
    alphabet = "abcdefghjkmnpqrstuvwxyz23456789"
    return ["-".join("".join(secrets.choice(alphabet) for _ in range(5)) for _ in range(2)) for _ in range(n)]


def verify_second_factor(code: str, auth: dict):
    """Accepts a TOTP code or an unused recovery code. Returns (ok, used_recovery, remaining_hashes)."""
    secret = decrypt(auth.get("totp", ""))
    code = (code or "").strip()[:32]
    if secret:
        counter = totp_counter(secret, code)
        if counter is not None and claim_counter(counter):
            return True, False, auth.get("recovery", [])
    hashes = list(auth.get("recovery", []))
    if re.fullmatch(r"[A-Za-z0-9]{5}-?[A-Za-z0-9]{5}", code):
        h = recovery_hash(code)
        hit = [x for x in hashes if hmac.compare_digest(x, h)]
        if hit:
            hashes.remove(hit[0])
            return True, True, hashes
    return False, False, hashes


# ------------------------------------------------------------------ request gates
def same_origin_request() -> bool:
    """Reject cross-site state-changing requests."""
    site = request.headers.get("Sec-Fetch-Site")
    if site:
        return site == "same-origin"
    origin = request.headers.get("Origin")
    return origin is None or urlparse(origin).netloc == request.host


def csrf_ok(session) -> bool:
    sent = request.headers.get("X-CSRF-Token", "")
    return bool(session) and hmac.compare_digest(sent.encode(), session["csrf"].encode())


def auth_required(allow_unenrolled=False):
    """Decorator: signed in, plus the CSRF header on writes.

    If 2FA is mandatory and the user has not enrolled yet, only routes marked allow_unenrolled=True pass.
    """
    def deco(fn):
        @wraps(fn)
        def wrapper(*a, **kw):
            s = current_session()
            if not s:
                return err("Not signed in.", 401)
            if request.method not in ("GET", "HEAD", "OPTIONS") and not csrf_ok(s):
                audit("csrf_failure", {"where": request.path})
                return err("Request refused.", 403)
            if s.get("needs2fa") and not allow_unenrolled:
                return err("Two-factor authentication must be set up first.", 403, code="2fa_required")
            return fn(*a, **kw)
        return wrapper
    return deco


def json_body():
    if request.content_length and request.content_length > config.MAX_JSON:
        return None
    data = request.get_json(silent=True)
    return data if isinstance(data, dict) else None


API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"


def apply_headers(resp):
    resp.headers.setdefault("Content-Security-Policy", API_CSP)
    if not config.DEV:
        resp.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    resp.headers.setdefault("Cache-Control", "no-store, max-age=0")
    return resp
