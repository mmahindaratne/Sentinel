"""Generate the Sentinel credentials for .env / your host's environment variables.

    python scripts/setup_env.py              # prompts for a password, prints the variables
    python scripts/setup_env.py --write      # also writes a local .env (SENTINEL_ENV=dev) if none exists
"""
import getpass
import secrets
import sys
from pathlib import Path

from argon2 import PasswordHasher

ROOT = Path(__file__).resolve().parent.parent


def main():
    write = "--write" in sys.argv
    username = input("Username [admin]: ").strip() or "admin"
    while True:
        pw = getpass.getpass("Password (min 12 characters): ")
        if len(pw) < 12:
            print("  too short, try again")
            continue
        if pw != getpass.getpass("Repeat password: "):
            print("  passwords differ, try again")
            continue
        break
    hashed = PasswordHasher(time_cost=3, memory_cost=65536, parallelism=4).hash(pw)
    secret = secrets.token_urlsafe(48)

    print("\n--- Hosting: add these as environment variables (paste the hash exactly, no quotes) ---")
    print(f"SENTINEL_USERNAME={username}")
    print(f"SENTINEL_PASSWORD_HASH={hashed}")
    print(f"SENTINEL_SECRET_KEY={secret}")

    if write:
        target = ROOT / ".env"
        if target.exists():
            print("\n.env already exists, not overwriting it.")
        else:
            target.write_text(
                "SENTINEL_ENV=dev\n"
                f"SENTINEL_USERNAME={username}\n"
                f"SENTINEL_PASSWORD_HASH='{hashed}'\n"  # single quotes: the hash contains $ characters
                f"SENTINEL_SECRET_KEY={secret}\n"
                "# DATABASE_URL=postgresql://...   (optional locally: SQLite is used when unset)\n"
                "# REDIS_URL=rediss://...          (optional locally: in-memory sessions when unset)\n")
            print("\nWrote .env for local development.")


if __name__ == "__main__":
    main()
