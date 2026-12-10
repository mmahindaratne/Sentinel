"""Central configuration. Everything comes from environment variables.

SENTINEL_ENV=dev    local: http cookies, SQLite + in-memory Redis fallbacks, debug-friendly
anything else       production: Secure __Host- cookies, HSTS, Postgres + Redis required
"""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

try:  # local development convenience only
    from dotenv import load_dotenv
    load_dotenv()
except ImportError:
    pass

ROOT = Path(__file__).resolve().parent.parent


def env(*names):
    for n in names:
        v = os.environ.get(n)
        if v and v.strip():
            return v.strip()
    return None


# Safe by default: anything other than SENTINEL_ENV=dev is production.
DEV = os.environ.get("SENTINEL_ENV", "production").strip().lower() == "dev"
ON_VERCEL = bool(os.environ.get("VERCEL"))

USERNAME = env("SENTINEL_USERNAME")
PASSWORD_HASH = env("SENTINEL_PASSWORD_HASH")
SECRET_KEY = env("SENTINEL_SECRET_KEY")
REQUIRE_2FA = env("SENTINEL_REQUIRE_2FA") == "1"   # optional by default; set to 1 to force it
ISSUER = env("SENTINEL_TOTP_ISSUER") or "Sentinel"
UI = env("SENTINEL_UI") != "0"                     # built-in web page at "/"; set SENTINEL_UI=0 for API only
WEB_DIR = ROOT / "web"

REDIS_URL = env("REDIS_URL", "KV_URL", "UPSTASH_REDIS_URL")
DATABASE_URL = env("DATABASE_URL", "POSTGRES_URL", "POSTGRES_URL_NON_POOLING")

USE_LOCAL_REDIS = DEV and not REDIS_URL
USE_SQLITE = DEV and not DATABASE_URL
SQLITE_PATH = os.environ.get("SENTINEL_SQLITE_PATH") or str(ROOT / ".data" / "sentinel.db")

AUDIT_STRICT = not DEV          # production: refuse sign-in if the audit write fails
DB_TIMEOUT = 10                 # serverless Postgres can take a few seconds to wake up
REDIS_TIMEOUT = 5

COOKIE = "sentinel_sid" if DEV else "__Host-sentinel_sid"
PRE_COOKIE = "sentinel_pre" if DEV else "__Host-sentinel_pre"

IDLE_TTL = 30 * 60              # sliding idle timeout
ABS_TTL = 8 * 60 * 60           # hard session lifetime
PRE_TTL = 5 * 60                # time allowed to enter the 2FA code
MAX_CODE_TRIES = 5
LOCK_WINDOW = 15 * 60
MAX_FAILS_PER_IP = 5
MAX_FAILS_GLOBAL = 25           # per hour, all IPs

MAX_BODY = 1024 * 1024          # hard cap on any request body
MAX_JSON = 600 * 1024           # cap on JSON bodies read by json_body()


def config_problems():
    problems = []
    if not USE_SQLITE and not DATABASE_URL:
        problems.append("DATABASE_URL is missing")
    if not DEV and DATABASE_URL and "localhost" in DATABASE_URL:
        problems.append("DATABASE_URL points at localhost in production")
    for name, val in [("SENTINEL_USERNAME", USERNAME), ("SENTINEL_PASSWORD_HASH", PASSWORD_HASH),
                      ("SENTINEL_SECRET_KEY", SECRET_KEY)]:
        if not val:
            problems.append(f"{name} is missing")
    if not DEV and not REDIS_URL:
        problems.append("REDIS_URL is missing (production needs a shared Redis such as Upstash)")
    if SECRET_KEY and len(SECRET_KEY) < 32:
        problems.append("SENTINEL_SECRET_KEY must be at least 32 characters")
    if PASSWORD_HASH and not PASSWORD_HASH.startswith("$argon2id$"):
        problems.append("SENTINEL_PASSWORD_HASH is not an argon2id hash (in .env wrap it in single quotes)")
    return problems


PROBLEMS = config_problems()

print(f"[sentinel] mode: {'dev' if DEV else 'production'}", file=sys.stderr)
if PROBLEMS:
    print("[sentinel] CONFIG PROBLEMS: " + "; ".join(PROBLEMS), file=sys.stderr)
if USE_LOCAL_REDIS:
    print("[sentinel] dev: using in-memory Redis stand-in (sessions reset on restart).", file=sys.stderr)
if USE_SQLITE:
    print(f"[sentinel] dev: using SQLite at {SQLITE_PATH} (set DATABASE_URL to use Postgres).", file=sys.stderr)
