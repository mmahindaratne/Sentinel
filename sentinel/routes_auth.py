"""Sign-in: password, then an authenticator/recovery code only if 2FA has been switched on."""
from __future__ import annotations

import pyotp
from flask import Blueprint, g, jsonify, make_response

from . import config, db
from .kv import r
from .security import (audit, auth_required, bump, check_password, check_username, claim_counter, clear_cookie,
                       clear_failures, create_pending, create_session, csrf_ok, current_session, decrypt, encrypt,
                       err, get_auth, is_locked, json_body, key, load_pending, new_recovery_codes, read_audit,
                       recovery_hash, register_failure, save_session, set_cookie, totp_counter, twofa_enabled,
                       verify_second_factor)

bp = Blueprint("sentinel_auth", __name__, url_prefix="/api/auth")


def _session_response(needs2fa_override=None, extra=None):
    needs = config.REQUIRE_2FA and not twofa_enabled() if needs2fa_override is None else needs2fa_override
    token, data = create_session(needs2fa=needs)
    resp = make_response(jsonify({"status": "ok", "csrf": data["csrf"], "needs2fa": needs, **(extra or {})}))
    set_cookie(resp, config.COOKIE, token, config.ABS_TTL)
    clear_cookie(resp, config.PRE_COOKIE)
    return resp


@bp.get("/me")
def me():
    s = current_session()
    if not s:
        return jsonify({"authed": False})
    return jsonify({"authed": True, "csrf": s["csrf"], "username": config.USERNAME,
                    "twofa": twofa_enabled(), "needs2fa": bool(s.get("needs2fa")),
                    "require2fa": config.REQUIRE_2FA})


@bp.post("/login")
def login():
    body = json_body()
    if body is None:
        return err("Bad request.", 400)
    if is_locked():
        audit("login_locked")
        return err("Too many attempts. Try again later.", 429)

    username = str(body.get("username", ""))[:128]
    password = str(body.get("password", ""))[:256]
    user_ok = check_username(username)
    pw_ok = check_password(password)  # always run, so timing does not reveal which half was wrong

    if not (user_ok and pw_ok):
        register_failure()
        audit("login_failure", {"username_match": user_ok, "password_ok": pw_ok})
        return err("Those details were not accepted.", 401)

    auth = get_auth()
    if twofa_enabled(auth):
        token = create_pending()
        audit("password_ok")
        resp = make_response(jsonify({"status": "2fa"}))
        set_cookie(resp, config.PRE_COOKIE, token, config.PRE_TTL)
        return resp

    if not audit("login_success", {"twofa": False}) and config.AUDIT_STRICT:
        return err("Sign-in is unavailable right now.", 503)
    clear_failures()
    return _session_response()


@bp.post("/verify")
def verify():
    body = json_body()
    if body is None:
        return err("Bad request.", 400)
    pending = load_pending()
    if not pending:
        return err("Your sign-in expired. Start again.", 401, restart=True)

    if is_locked():
        r().delete(g.pending_key)
        audit("login_locked")
        resp = make_response(jsonify({"error": "Too many attempts. Try again later.", "restart": True}), 429)
        clear_cookie(resp, config.PRE_COOKIE)
        return resp

    auth = get_auth()
    ok, used_recovery, remaining = verify_second_factor(str(body.get("code", "")), auth)
    if ok:
        if used_recovery:
            auth["recovery"] = remaining
            with db.conn() as c:
                db.put_record(c, "auth", "user", auth)
        if not audit("login_success", {"twofa": True, "recovery_code": used_recovery}) and config.AUDIT_STRICT:
            r().delete(g.pending_key)
            return err("Sign-in is unavailable right now.", 503)
        r().delete(g.pending_key)
        clear_failures()
        return _session_response(needs2fa_override=False,
                                 extra={"recoveryLeft": len(remaining)} if used_recovery else None)

    register_failure()
    audit("2fa_failure")
    if bump(key("pretries", g.pid), config.PRE_TTL) >= config.MAX_CODE_TRIES:
        r().delete(g.pending_key)
        resp = make_response(jsonify({"error": "Too many incorrect codes. Sign in again.", "restart": True}), 401)
        clear_cookie(resp, config.PRE_COOKIE)
        return resp
    return err("That code was not accepted.", 401)


@bp.post("/logout")
def logout():
    s = current_session()
    if not s:
        return jsonify({"status": "ok"})
    if not csrf_ok(s):
        audit("csrf_failure", {"where": "logout"})
        return err("Request refused.", 403)
    r().delete(g.session_key)
    audit("logout")
    resp = make_response(jsonify({"status": "ok"}))
    clear_cookie(resp, config.COOKIE)
    return resp


@bp.get("/audit")
@auth_required()
def audit_view():
    """The 100 most recent security events, with the hash chain verified."""
    rows, chain_ok = read_audit(100)
    return jsonify({"rows": rows, "chainOk": chain_ok})


# ------------------------------------------------------------------ optional 2FA management
def _reauth(body):
    """Sensitive changes need the password again; failures count towards the lockout."""
    if is_locked():
        return err("Too many attempts. Try again later.", 429)
    if not check_password(str(body.get("password", ""))[:256]):
        register_failure()
        audit("reauth_failure")
        return err("That password was not accepted.", 401)
    return None


@bp.post("/2fa/setup")
@auth_required(allow_unenrolled=True)
def setup():
    body = json_body() or {}
    if twofa_enabled():
        return err("Two-factor authentication is already on.", 409)
    bad = _reauth(body)
    if bad:
        return bad
    secret = pyotp.random_base32()
    r().set(key("2fa", "setup", g.sid), encrypt(secret), ex=600)
    uri = pyotp.TOTP(secret).provisioning_uri(name=config.USERNAME, issuer_name=config.ISSUER)
    audit("2fa_setup_started")
    return jsonify({"secret": secret, "uri": uri})


@bp.post("/2fa/enable")
@auth_required(allow_unenrolled=True)
def enable():
    body = json_body() or {}
    raw = r().get(key("2fa", "setup", g.sid))
    secret = decrypt(raw) if raw else None
    if not secret:
        return err("Setup expired. Start again.", 410)
    counter = totp_counter(secret, str(body.get("code", ""))[:16])
    if counter is None or not claim_counter(counter):
        register_failure()
        return err("That code was not accepted.", 401)
    codes = new_recovery_codes()
    with db.conn() as c:
        db.put_record(c, "auth", "user", {"enabled": True, "totp": encrypt(secret),
                                          "recovery": [recovery_hash(x) for x in codes], "enabled_at": db.now()})
    r().delete(key("2fa", "setup", g.sid))
    s = current_session()
    if s.get("needs2fa"):
        s["needs2fa"] = False
        save_session(s)
    audit("2fa_enabled")
    return jsonify({"status": "ok", "recoveryCodes": codes})


@bp.post("/2fa/disable")
@auth_required()
def disable():
    body = json_body() or {}
    if config.REQUIRE_2FA:
        return err("Two-factor authentication is required and cannot be switched off.", 403)
    auth = get_auth()
    if not twofa_enabled(auth):
        return err("Two-factor authentication is not on.", 409)
    bad = _reauth(body)
    if bad:
        return bad
    ok, _, _ = verify_second_factor(str(body.get("code", "")), auth)
    if not ok:
        register_failure()
        audit("2fa_disable_failure")
        return err("That code was not accepted.", 401)
    with db.conn() as c:
        db.delete_record(c, "auth", "user")
    audit("2fa_disabled")
    return jsonify({"status": "ok"})
