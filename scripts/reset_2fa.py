"""Lost your authenticator AND your recovery codes? Switch 2FA off from the command line.

    DATABASE_URL="postgresql://..." python scripts/reset_2fa.py       (production database)
    python scripts/reset_2fa.py                                       (local SQLite / .env)

You need access to the database credentials, which is the point: only the owner can do this.
"""
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
os.environ.setdefault("SENTINEL_ENV", "dev")  # only selects the local fallbacks; DATABASE_URL still wins

from sentinel import db  # noqa: E402

db.ensure_ready()
with db.conn() as c:
    db.delete_record(c, "auth", "user")
print("Two-factor authentication has been switched off. Sign in with your password and set it up again.")
