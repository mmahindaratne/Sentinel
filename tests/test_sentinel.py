"""End-to-end tests for Sentinel. Run from the project root:  python -m unittest discover -s tests -v"""
import os
import re
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

# Configuration is read when the package is imported, so set the environment first.
_TMP = tempfile.mkdtemp(prefix="sentinel-test-")
_DB = os.path.join(_TMP, "test.db")
PASSWORD = "correct horse battery staple"
from argon2 import PasswordHasher  # noqa: E402

for var in ("DATABASE_URL", "POSTGRES_URL", "POSTGRES_URL_NON_POOLING", "REDIS_URL", "KV_URL", "UPSTASH_REDIS_URL",
            "VERCEL"):
    os.environ.pop(var, None)
os.environ.update({
    "SENTINEL_ENV": "dev",
    "SENTINEL_USERNAME": "tester",
    "SENTINEL_PASSWORD_HASH": PasswordHasher(time_cost=1, memory_cost=8192, parallelism=1).hash(PASSWORD),
    "SENTINEL_SECRET_KEY": "k" * 48,
    "SENTINEL_SQLITE_PATH": _DB,
})
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import pyotp  # noqa: E402
from flask import Blueprint, jsonify  # noqa: E402

from sentinel import config, db, kv, security  # noqa: E402
from sentinel.app import create_app  # noqa: E402
from sentinel.security import auth_required, key  # noqa: E402

UA = {"User-Agent": "sentinel-tests/1.0"}


def fresh_code(secret):
    """A valid TOTP code for a step that has not been claimed yet (steps are single-use)."""
    otp = pyotp.TOTP(secret)
    cur = int(time.time() // 30)
    for step in (cur + 1, cur - 1, cur):
        if kv.r().get(key("totp", str(step))) is None:
            return otp.generate_otp(step)
    raise AssertionError("no unclaimed TOTP step available")


def wrong_code(secret):
    otp = pyotp.TOTP(secret)
    cur = int(time.time() // 30)
    valid = {otp.generate_otp(cur + o) for o in (-1, 0, 1)}
    return "000000" if "000000" not in valid else "111111"


class Base(unittest.TestCase):
    def setUp(self):
        if os.path.exists(_DB):
            os.remove(_DB)
        kv._client = None
        db._ready = False
        self.app = create_app()

        bp = Blueprint("example", __name__)

        @bp.get("/api/protected/ping")
        @auth_required()
        def ping():
            return jsonify(ok=True)

        @bp.post("/api/protected/echo")
        @auth_required()
        def echo():
            return jsonify(ok=True)

        self.app.register_blueprint(bp)
        self.c = self.app.test_client()

    # helpers
    def login(self, password=PASSWORD, username="tester", **kw):
        return self.c.post("/api/auth/login", json={"username": username, "password": password},
                           headers=UA, **kw)

    def signed_in(self):
        res = self.login()
        self.assertEqual(res.status_code, 200, res.get_data(as_text=True))
        return res.get_json()["csrf"]

    def post(self, path, csrf, body=None):
        return self.c.post(path, json=body or {}, headers={**UA, "X-CSRF-Token": csrf})

    def enrol_2fa(self):
        """Sign in and switch 2FA on. Returns (secret, recovery_codes, csrf)."""
        csrf = self.signed_in()
        setup = self.post("/api/auth/2fa/setup", csrf, {"password": PASSWORD})
        self.assertEqual(setup.status_code, 200)
        secret = setup.get_json()["secret"]
        enable = self.post("/api/auth/2fa/enable", csrf, {"code": fresh_code(secret)})
        self.assertEqual(enable.status_code, 200, enable.get_data(as_text=True))
        return secret, enable.get_json()["recoveryCodes"], csrf

    def events(self):
        rows, ok = security.read_audit(500)
        return [r["event"] for r in rows], ok


class TestBasics(Base):
    def test_health_and_security_headers(self):
        res = self.c.get("/api/health")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.get_json(), {"status": "ok", "configured": True})
        self.assertEqual(res.headers["X-Frame-Options"], "DENY")
        self.assertEqual(res.headers["X-Content-Type-Options"], "nosniff")
        self.assertIn("default-src 'none'", res.headers["Content-Security-Policy"])
        self.assertIn("no-store", res.headers["Cache-Control"])

    def test_protected_route_needs_session(self):
        self.assertEqual(self.c.get("/api/protected/ping").status_code, 401)
        self.assertFalse(self.c.get("/api/auth/me").get_json()["authed"])

    def test_cross_site_writes_are_refused(self):
        res = self.c.post("/api/auth/login", json={"username": "tester", "password": PASSWORD},
                          headers={**UA, "Sec-Fetch-Site": "cross-site"})
        self.assertEqual(res.status_code, 403)
        res = self.c.post("/api/auth/login", json={"username": "tester", "password": PASSWORD},
                          headers={**UA, "Origin": "https://evil.example"})
        self.assertEqual(res.status_code, 403)

    def test_unsupported_content_type(self):
        res = self.c.post("/api/auth/login", data="x", content_type="text/plain", headers=UA)
        self.assertEqual(res.status_code, 415)

    def test_unknown_route_is_generic(self):
        res = self.c.get("/api/nope")
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.get_json(), {"error": "Not found."})


class TestSignIn(Base):
    def test_wrong_password_and_wrong_username_look_identical(self):
        a = self.login(password="nope nope nope nope")
        b = self.login(username="someone-else")
        self.assertEqual((a.status_code, a.get_json()), (b.status_code, b.get_json()))
        self.assertEqual(a.status_code, 401)

    def test_full_session_lifecycle(self):
        res = self.login()
        self.assertEqual(res.status_code, 200)
        cookie = [h for h in res.headers.getlist("Set-Cookie") if h.startswith("sentinel_sid=")][0]
        self.assertIn("HttpOnly", cookie)
        self.assertIn("SameSite=Strict", cookie)
        csrf = res.get_json()["csrf"]

        me = self.c.get("/api/auth/me", headers=UA).get_json()
        self.assertTrue(me["authed"])
        self.assertEqual(me["username"], "tester")
        self.assertEqual(self.c.get("/api/protected/ping", headers=UA).status_code, 200)

        # Writes need the CSRF header.
        self.assertEqual(self.c.post("/api/protected/echo", json={}, headers=UA).status_code, 403)
        self.assertEqual(self.post("/api/protected/echo", csrf).status_code, 200)

        # Logout needs it too, and then the session is really gone.
        self.assertEqual(self.c.post("/api/auth/logout", headers=UA).status_code, 403)
        self.assertEqual(self.post("/api/auth/logout", csrf).status_code, 200)
        self.assertEqual(self.c.get("/api/protected/ping", headers=UA).status_code, 401)

    def test_session_is_bound_to_the_browser(self):
        self.signed_in()
        res = self.c.get("/api/protected/ping", headers={"User-Agent": "someone-elses-browser"})
        self.assertEqual(res.status_code, 401)
        self.assertIn("session_rejected", self.events()[0])
        # The stolen-cookie attempt also ends the real session.
        self.assertEqual(self.c.get("/api/protected/ping", headers=UA).status_code, 401)

    def test_lockout_after_repeated_failures(self):
        for _ in range(config.MAX_FAILS_PER_IP):
            self.assertEqual(self.login(password="wrong wrong wrong").status_code, 401)
        res = self.login()  # even the right password is refused while locked
        self.assertEqual(res.status_code, 429)
        self.assertIn("login_locked", self.events()[0])

    def test_redis_keys_are_namespaced(self):
        self.signed_in()
        self.login(password="wrong wrong wrong")
        keys = list(kv.r()._d)
        self.assertTrue(keys)
        self.assertTrue(all(k.startswith("sentinel:") for k in keys), keys)


class TestTwoFactor(Base):
    def test_enrol_then_sign_in_with_replay_protection(self):
        secret, codes, csrf = self.enrol_2fa()
        self.assertEqual(len(codes), 8)
        self.assertTrue(all(re.fullmatch(r"[a-z2-9]{5}-[a-z2-9]{5}", c) for c in codes))

        # The secret is encrypted at rest, and the recovery codes are stored hashed.
        with db.conn() as c:
            rec = db.get_record(c, "auth", "user")
        self.assertNotIn(secret, rec["totp"])
        self.assertEqual(security.decrypt(rec["totp"]), secret)
        self.assertFalse(any(code in str(rec["recovery"]) for code in codes))

        uri = self.post("/api/auth/2fa/setup", csrf, {"password": PASSWORD})
        self.assertEqual(uri.status_code, 409)  # already on

        self.post("/api/auth/logout", csrf)
        res = self.login()
        self.assertEqual(res.get_json(), {"status": "2fa"})
        self.assertFalse(self.c.get("/api/auth/me", headers=UA).get_json()["authed"])

        # The code used to enrol cannot be replayed to sign in.
        used = [int(k.split(":")[-1]) for k in kv.r()._d if k.startswith("sentinel:totp:")][0]
        replay = self.c.post("/api/auth/verify", json={"code": pyotp.TOTP(secret).generate_otp(used)}, headers=UA)
        self.assertEqual(replay.status_code, 401)
        bad = self.c.post("/api/auth/verify", json={"code": wrong_code(secret)}, headers=UA)
        self.assertEqual(bad.status_code, 401)

        ok = self.c.post("/api/auth/verify", json={"code": fresh_code(secret)}, headers=UA)
        self.assertEqual(ok.status_code, 200, ok.get_data(as_text=True))
        self.assertNotIn("recoveryLeft", ok.get_json())
        me = self.c.get("/api/auth/me", headers=UA).get_json()
        self.assertTrue(me["authed"] and me["twofa"])

    def test_enrol_rejects_wrong_password_and_wrong_code(self):
        csrf = self.signed_in()
        self.assertEqual(self.post("/api/auth/2fa/setup", csrf, {"password": "nope nope nope"}).status_code, 401)
        setup = self.post("/api/auth/2fa/setup", csrf, {"password": PASSWORD}).get_json()
        self.assertIn("issuer=Sentinel", setup["uri"])
        bad = self.post("/api/auth/2fa/enable", csrf, {"code": wrong_code(setup["secret"])})
        self.assertEqual(bad.status_code, 401)
        with db.conn() as c:
            self.assertIsNone(db.get_record(c, "auth", "user"))

    def test_recovery_codes_work_once(self):
        secret, codes, csrf = self.enrol_2fa()
        self.post("/api/auth/logout", csrf)

        self.login()
        first = self.c.post("/api/auth/verify", json={"code": codes[0].upper().replace("-", "")}, headers=UA)
        self.assertEqual(first.status_code, 200, first.get_data(as_text=True))
        self.assertEqual(first.get_json()["recoveryLeft"], 7)
        self.post("/api/auth/logout", first.get_json()["csrf"])

        self.login()
        reuse = self.c.post("/api/auth/verify", json={"code": codes[0]}, headers=UA)
        self.assertEqual(reuse.status_code, 401)
        other = self.c.post("/api/auth/verify", json={"code": codes[1]}, headers=UA)
        self.assertEqual(other.status_code, 200)
        self.assertEqual(other.get_json()["recoveryLeft"], 6)

    def test_too_many_wrong_codes_restarts_sign_in(self):
        secret, _, csrf = self.enrol_2fa()
        self.post("/api/auth/logout", csrf)
        self.login()
        last = None
        for _ in range(config.MAX_CODE_TRIES):
            last = self.c.post("/api/auth/verify", json={"code": wrong_code(secret)}, headers=UA)
        self.assertEqual(last.status_code, 401)
        self.assertTrue(last.get_json().get("restart"))
        again = self.c.post("/api/auth/verify", json={"code": fresh_code(secret)}, headers=UA)
        self.assertEqual(again.status_code, 401)  # the pending sign-in is gone

    def test_disable_needs_password_and_code(self):
        secret, _, csrf = self.enrol_2fa()
        self.assertEqual(self.post("/api/auth/2fa/disable", csrf,
                                   {"password": "nope nope nope", "code": fresh_code(secret)}).status_code, 401)
        self.assertEqual(self.post("/api/auth/2fa/disable", csrf,
                                   {"password": PASSWORD, "code": wrong_code(secret)}).status_code, 401)
        ok = self.post("/api/auth/2fa/disable", csrf, {"password": PASSWORD, "code": fresh_code(secret)})
        self.assertEqual(ok.status_code, 200, ok.get_data(as_text=True))
        self.post("/api/auth/logout", csrf)
        self.assertEqual(self.login().get_json()["status"], "ok")  # straight in, no second step

    def test_required_2fa_blocks_everything_until_enrolled(self):
        with mock.patch.object(config, "REQUIRE_2FA", True):
            res = self.login()
            self.assertTrue(res.get_json()["needs2fa"])
            csrf = res.get_json()["csrf"]
            blocked = self.c.get("/api/protected/ping", headers=UA)
            self.assertEqual(blocked.status_code, 403)
            self.assertEqual(blocked.get_json()["code"], "2fa_required")

            setup = self.post("/api/auth/2fa/setup", csrf, {"password": PASSWORD})
            self.assertEqual(setup.status_code, 200)
            enable = self.post("/api/auth/2fa/enable", csrf, {"code": fresh_code(setup.get_json()["secret"])})
            self.assertEqual(enable.status_code, 200)
            self.assertEqual(self.c.get("/api/protected/ping", headers=UA).status_code, 200)

            secret_code = fresh_code(setup.get_json()["secret"])
            off = self.post("/api/auth/2fa/disable", csrf, {"password": PASSWORD, "code": secret_code})
            self.assertEqual(off.status_code, 403)


class TestAuditChain(Base):
    def test_events_are_recorded_and_chain_verifies(self):
        csrf = self.signed_in()
        self.login(password="wrong wrong wrong")
        self.post("/api/auth/logout", csrf)
        events, ok = self.events()
        self.assertTrue(ok)
        for expected in ("login_success", "login_failure", "logout"):
            self.assertIn(expected, events)

        self.signed_in()
        res = self.c.get("/api/auth/audit", headers=UA).get_json()
        self.assertTrue(res["chainOk"])
        self.assertGreaterEqual(len(res["rows"]), 3)

    def test_editing_a_row_is_detected(self):
        csrf = self.signed_in()
        self.post("/api/auth/logout", csrf)
        self.signed_in()
        raw = sqlite3.connect(_DB)
        raw.execute("UPDATE sentinel_audit SET payload = payload || ' ' WHERE id = 2")
        raw.commit()
        raw.close()
        self.assertFalse(security.read_audit(100)[1])

    def test_deleting_a_row_is_detected(self):
        csrf = self.signed_in()
        self.post("/api/auth/logout", csrf)
        self.signed_in()
        self.post("/api/auth/logout", csrf)
        raw = sqlite3.connect(_DB)
        raw.execute("DELETE FROM sentinel_audit WHERE id = 2")
        raw.commit()
        raw.close()
        self.assertFalse(security.read_audit(100)[1])


class TestWebUI(Base):
    WEB = Path(__file__).resolve().parent.parent / "web"

    def test_page_is_served_with_a_strict_csp(self):
        res = self.c.get("/")
        self.assertEqual(res.status_code, 200)
        self.assertIn("text/html", res.content_type)
        csp = res.headers["Content-Security-Policy"]
        self.assertIn("script-src 'self'", csp)
        self.assertIn("style-src 'self'", csp)
        self.assertNotIn("unsafe-inline", csp)
        self.assertNotIn("unsafe-eval", csp)
        self.assertIn("frame-ancestors 'none'", csp)
        self.assertIn(b"Sentinel", res.data)

    def test_assets_are_served_with_correct_types(self):
        for name, kind in (("app.css", "text/css"), ("explainer.js", "javascript"), ("live.js", "javascript")):
            res = self.c.get("/assets/" + name)
            self.assertEqual(res.status_code, 200, name)
            self.assertIn(kind, res.content_type, name)
            self.assertEqual(res.headers["X-Content-Type-Options"], "nosniff")

    def test_assets_cannot_escape_the_web_folder(self):
        for path in ("/assets/../sentinel/config.py", "/assets/%2e%2e/sentinel/config.py",
                     "/assets/..%2fsentinel%2fconfig.py", "/assets/missing.js"):
            res = self.c.get(path)
            self.assertNotEqual(res.status_code, 200, path)
            self.assertNotIn(b"SENTINEL_SECRET_KEY", res.data, path)

    def test_ui_can_be_switched_off(self):
        with mock.patch.object(config, "UI", False):
            self.assertEqual(self.c.get("/").status_code, 404)
            self.assertEqual(self.c.get("/assets/app.css").status_code, 404)
            self.assertEqual(self.c.get("/api/health").status_code, 200)

    def test_page_still_loads_when_settings_are_missing(self):
        with mock.patch.object(config, "PROBLEMS", ["SENTINEL_USERNAME is missing"]):
            self.assertEqual(self.c.get("/").status_code, 200)
            self.assertEqual(self.c.get("/api/auth/me").status_code, 503)
            health = self.c.get("/api/health").get_json()
            self.assertFalse(health["configured"])
            self.assertEqual(health["problems"], ["SENTINEL_USERNAME is missing"])  # dev only

    def test_problem_details_are_never_shown_in_production(self):
        with mock.patch.object(config, "PROBLEMS", ["secret detail"]), mock.patch.object(config, "DEV", False):
            self.assertEqual(self.c.get("/api/health").get_json(), {"status": "ok", "configured": False})

    def test_pages_contain_no_inline_code_the_csp_would_block(self):
        html = (self.WEB / "index.html").read_text(encoding="utf-8")
        self.assertNotIn('style="', html)
        self.assertNotRegex(html, r"<script(?![^>]*\bsrc=)")
        self.assertNotRegex(html, r"\son[a-z]+\s*=")
        for name in ("explainer.js", "live.js"):
            js = (self.WEB / name).read_text(encoding="utf-8")
            self.assertNotIn('style="', js, name)
            self.assertNotIn("eval(", js, name)
        self.assertNotIn("innerHTML", (self.WEB / "live.js").read_text(encoding="utf-8"))

    def test_page_cannot_be_posted_to(self):
        self.assertEqual(self.c.post("/", json={}, headers=UA).status_code, 405)


class TestHelpers(unittest.TestCase):
    def test_totp_window_is_plus_minus_one_step(self):
        secret = pyotp.random_base32()
        otp = pyotp.TOTP(secret)
        cur = int(time.time() // 30)
        self.assertEqual(security.totp_counter(secret, otp.generate_otp(cur)), cur)
        self.assertEqual(security.totp_counter(secret, " " + otp.generate_otp(cur + 1)[:3] + " "
                                               + otp.generate_otp(cur + 1)[3:]), cur + 1)
        self.assertIsNone(security.totp_counter(secret, otp.generate_otp(cur - 5)))
        self.assertIsNone(security.totp_counter(secret, "abcdef"))
        self.assertIsNone(security.totp_counter(secret, ""))

    def test_recovery_hash_ignores_case_and_dashes(self):
        self.assertEqual(security.recovery_hash("ABCDE-fghjk"), security.recovery_hash("abcdefghjk"))


if __name__ == "__main__":
    unittest.main()
