#!/usr/bin/env python3
"""PREVIEW ONLY: fake API with sample data, no real security. Never deploy this.
Sign in with demo / demo-password-123, any 6-digit code."""
import http.server, json, pathlib, sys, time

ROOT = pathlib.Path(__file__).resolve().parent.parent
SECRET = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"


def fresh():
    rows = []
    events = [("login.success", "password"), ("login.failed", "bad password"), ("2fa.verified", "totp"),
              ("logout", "user request"), ("session.expired", "idle timeout"), ("login.rate_limited", "5 attempts")]
    for i in range(34):
        ev, detail = events[(i * 5 + i // 4) % len(events)]
        rows.append({"ts": f"2026-12-{10 - i // 8:02d} {22 - i % 8 * 2:02d}:{(i * 17) % 60:02d}:{(i * 29) % 60:02d}",
                     "event": ev, "ip": f"203.0.113.{10 + i % 5}", "detail": detail})
    return {"authed": False, "twofa": False, "rows": rows, "sessions": [
        {"id": "a", "agent": "Firefox on Linux", "ip": "203.0.113.10", "lastSeen": "just now", "current": True},
        {"id": "b", "agent": "Safari on iPhone", "ip": "198.51.100.24", "lastSeen": "2 hours ago", "current": False}]}


STATE = fresh()


def log(event, detail):
    STATE["rows"].insert(0, {"ts": time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime()),
                             "event": event, "ip": "203.0.113.10", "detail": detail})


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT), **k)

    def log_message(self, *a):
        pass

    def reply(self, data, status=200):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def me(self):
        return {"authed": STATE["authed"], "username": "demo", "csrf": "mock", "twofa": STATE["twofa"]}

    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/api/health":
            return self.reply({"configured": True, "features": {"sessions": True, "password": True}})
        if p == "/api/auth/me":
            return self.reply(self.me())
        if p.startswith("/api/") and not STATE["authed"]:
            return self.reply({"error": "Signed out."}, 401)
        if p == "/api/auth/audit":
            return self.reply({"chainOk": True, "rows": STATE["rows"]})
        if p == "/api/auth/sessions":
            return self.reply({"sessions": STATE["sessions"]})
        return super().do_GET()

    def do_POST(self):
        global STATE
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or "{}")
        p = self.path
        if p == "/api/reset":
            STATE = fresh()
        elif p == "/api/auth/login":
            if (body.get("username"), body.get("password")) != ("demo", "demo-password-123"):
                return self.reply({"error": "Access denied."}, 401)
            if STATE["twofa"]:
                return self.reply({"status": "2fa"})
            STATE["authed"] = True
            log("login.success", "password")
            return self.reply({"status": "ok", "csrf": "mock"})
        elif p == "/api/auth/verify":
            STATE["authed"] = True
            log("2fa.verified", "totp")
            return self.reply({"csrf": "mock"})
        elif not STATE["authed"]:
            return self.reply({"error": "Signed out."}, 401)
        elif p == "/api/auth/logout":
            STATE["authed"] = False
            log("logout", "user request")
        elif p == "/api/auth/2fa/setup":
            return self.reply({"secret": SECRET})
        elif p == "/api/auth/2fa/enable":
            STATE["twofa"] = True
            log("2fa.enabled", "totp")
            return self.reply({"recoveryCodes": [f"DEMO-{n:04d}-CODE" for n in range(1, 9)]})
        elif p == "/api/auth/sessions/revoke":
            STATE["sessions"] = [s for s in STATE["sessions"] if s["id"] != body.get("id")]
            log("session.revoked", "user request")
        elif p == "/api/auth/sessions/revoke-all":
            STATE["authed"] = False
        elif p == "/api/auth/password":
            return self.reply({"csrf": "mock"})
        else:
            return self.reply({"error": "Not found."}, 404)
        self.reply({})


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    print(f"PREVIEW ONLY: http://localhost:{port}")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), Handler).serve_forever()
