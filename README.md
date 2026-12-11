# Sentinel

A small, self-contained sign-in engine for Flask. One owner account, password plus optional authenticator-app
2FA, recovery codes, brute-force lockout, and a tamper-evident audit log. It serves a portfolio page with the
console built in.

## What it does

| Area | Detail |
|---|---|
| Passwords | argon2id hash held in an environment variable, never in the database |
| Sessions | Random token in an `HttpOnly`, `SameSite=Strict` cookie (`__Host-` prefixed in production). Server-side in Redis, 30 min idle / 8 h absolute, bound to the browser's User-Agent |
| CSRF | Cross-site writes refused (`Sec-Fetch-Site` / `Origin`) plus a per-session `X-CSRF-Token` header on every write |
| 2FA | Optional TOTP (±1 step, each step usable once), 8 single-use recovery codes. Secret encrypted at rest. Can be made mandatory |
| Throttling | 5 failures per IP per 15 min, 25 per hour overall, 5 tries per 2FA prompt. Sensitive changes re-ask for the password |
| Audit log | Every event is hash-chained; `GET /api/auth/audit` reports whether the chain is intact |
| Headers | CSP, HSTS (production), `nosniff`, frame denial, `no-store` |

## Quick start (local)

```bash
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python scripts/setup_env.py --write      # asks for a password, writes .env
python -m sentinel.dev                   # app on http://127.0.0.1:5000
python -m unittest discover -s tests     # optional: run the test suite
```

Locally it uses SQLite (`.data/sentinel.db`) and in-memory sessions, so no database or Redis is needed.

## The built-in web page

Open **http://127.0.0.1:5000** in a browser.

- **Portfolio** (default view): profile, skills, projects, a recorded console walkthrough and a Sentinel case study.
- **Console** (`#console`): sign in, enter a 2FA code, set 2FA up with a QR code or switch it off, and search,
  filter, page through and export the audit log. It warns before the idle timeout.
- **Theme:** follows the system light or dark setting until you pick one.

Setup errors are shown in detail only on `localhost`; other hosts see a generic "Console unavailable" card.
The page is plain files in `web/`, served under `/assets/`, with a strict Content-Security-Policy (no inline scripts
or styles). Set `SENTINEL_UI=0` to turn it off and run API-only.

The walkthrough (`web/demo.mp4`) was recorded against a stand-in server with sample data. It shows session revoking
and a password panel, which Sentinel does not provide yet (see below).

### Optional content

| Task | How |
|---|---|
| Link previews | Replace `YOUR-DOMAIN` in `web/index.html` |
| CV and email | Add `web/cv.pdf`, then uncomment the block in `web/index.html` |
| Latest posts and videos | `python scripts/build_feed.py` writes `web/feed.json` |
| Build version in the footer | `python scripts/stamp_version.py` writes `web/version.json` |

### Preview without the backend

`python tools/mock_server.py`, then open http://localhost:8765 and sign in with `demo` / `demo-password-123`.
It is a fake API with no security. Never deploy it.

### Console features waiting on server support

The page has screens for these, hidden until `GET /api/health` returns `features.sessions`, `features.password` or
`features.passkeys` as `true`. **The endpoints are not implemented.**

| Method and path | Request | Success response |
|---|---|---|
| `GET /api/auth/sessions` | | `{sessions: [{id, agent, ip, lastSeen, current}]}` |
| `POST /api/auth/sessions/revoke` | `{id}` | `{}` |
| `POST /api/auth/sessions/revoke-all` | | `{}` (ends the current session too) |
| `POST /api/auth/password` | `{current, new}` | `{csrf}` |
| `POST /api/auth/passkey/register/options` | `{password}` | `{publicKey}` |
| `POST /api/auth/passkey/register/verify` | `{credential}` | `{}` |
| `POST /api/auth/passkey/login/options` | | `{publicKey}` |
| `POST /api/auth/passkey/login/verify` | `{credential}` | `{csrf}`, and sets the session cookie |

Notes for implementing them:

- A session `id` must not be the cookie token.
- The password hash lives in an environment variable, so changing it from the page needs somewhere writable to store
  the hash first.
- Passkeys need a WebAuthn library, single-use challenges, origin and RP ID checks, and required user verification.
  Binary fields are base64url.

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `SENTINEL_USERNAME` | yes | The account name |
| `SENTINEL_PASSWORD_HASH` | yes | argon2id hash from `scripts/setup_env.py` |
| `SENTINEL_SECRET_KEY` | yes | 32+ random characters; signs lookups and encrypts the 2FA secret |
| `SENTINEL_ENV` | no | `dev` for local use. Anything else is production |
| `SENTINEL_REQUIRE_2FA` | no | `1` forces 2FA enrolment before anything protected is reachable |
| `SENTINEL_TOTP_ISSUER` | no | Name shown in the authenticator app (default `Sentinel`) |
| `SENTINEL_UI` | no | `0` disables the built-in web page (API only). On by default |
| `DATABASE_URL` | production | Postgres connection string |
| `REDIS_URL` | production | Redis connection string (Upstash works) |

If anything required is missing, every `/api/` route except `/api/health` returns 503 and the reason is logged. The
web page still loads so it can tell you what to fix.

## Endpoints

| Method and path | Purpose |
|---|---|
| `GET /api/health` | Liveness, and whether config is complete |
| `GET /api/auth/me` | Current session state and CSRF token |
| `POST /api/auth/login` | `{username, password}`. Returns a session, or `{status: "2fa"}` |
| `POST /api/auth/verify` | `{code}` TOTP or recovery code, completes a 2FA sign-in |
| `POST /api/auth/logout` | Ends the session (needs `X-CSRF-Token`) |
| `GET /api/auth/audit` | Recent events and chain check (signed in) |
| `POST /api/auth/2fa/setup` | `{password}` returns the secret and `otpauth://` URI |
| `POST /api/auth/2fa/enable` | `{code}` turns 2FA on and returns recovery codes (shown once) |
| `POST /api/auth/2fa/disable` | `{password, code}` turns it off (blocked when required) |

## Protecting your own routes

```python
from flask import jsonify
from sentinel.app import app
from sentinel.security import auth_required

@app.get("/api/reports")
@auth_required()
def reports():
    return jsonify(ok=True)
```

`auth_required()` returns 401 when not signed in, enforces the CSRF header on writes, and blocks access while
mandatory 2FA is not yet set up. Your front end reads `csrf` from `/api/auth/me` or the login response and sends it
as `X-CSRF-Token` on every non-GET request, with `credentials: "same-origin"`.

## Deploying to Vercel

1. Create a Postgres database and a Redis (Upstash) instance and attach them to the project.
2. Add `SENTINEL_USERNAME`, `SENTINEL_PASSWORD_HASH` and `SENTINEL_SECRET_KEY` as environment variables. Paste the
   hash without quotes. Do **not** set `SENTINEL_ENV`.
3. Deploy. Tables are created on the first request, or run `psql "$DATABASE_URL" -f schema.sql`.

`vercel.json` sends every path to `api/index.py` (which also serves the web page) and bundles the `web/` folder with
the function. Add `tools/` and `.venv/` to `.vercelignore`.

## Operations

- **Lost the authenticator and recovery codes:** `DATABASE_URL="..." python scripts/reset_2fa.py`
- **Change the password:** run `python scripts/setup_env.py`, then replace `SENTINEL_PASSWORD_HASH`. Existing sessions
  stay valid until they expire, so rotate `SENTINEL_SECRET_KEY` too if you want to force everyone out. Rotating the key
  also disables the stored 2FA secret, so reset 2FA afterwards.
- **Revoke every session:** flush the `sentinel:sess:*` keys in Redis.

## Limits

- One account, defined by environment variables. It is not a multi-user system.
- Sessions are bound to the User-Agent string, not to the IP address.
- The Postgres and real-Redis code paths use the same queries and commands as the tested SQLite and in-memory
  paths, but the included tests only exercise the latter.
- The web page was tested in Chromium against the local server. Serving it on Vercel (the rewrite and bundled
  `web/` folder) has not been tried.
- The current web page was tested in Chromium against `tools/mock_server.py`, not against the Flask app.
- Passkey screens are untested.
- Audit search and CSV export cover only the entries `GET /api/auth/audit` returns.

## Layout

```
sentinel/        config, db, kv, security (core), routes_auth, app
web/             built-in page: index.html, app.css, live.js, theme.js, qrcode.js (MIT), images, demo video
api/index.py     Vercel entry point
scripts/         setup_env.py, reset_2fa.py, build_feed.py, stamp_version.py
tools/           mock_server.py (local preview only)
tests/           end-to-end tests
schema.sql       Postgres schema (also applied automatically)
```
