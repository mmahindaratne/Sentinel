"""Database layer: Postgres in production, SQLite fallback for local development.

Queries are written with %s placeholders; they are translated to ? for SQLite.
All timestamps are ISO-8601 strings, which sort correctly in both engines.

Sentinel owns two tables, both prefixed so they can share a database with an application:
  sentinel_records  small JSON records (the optional 2FA enrolment lives here)
  sentinel_audit    the hash-chained audit log
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path

from . import config

PG = not config.USE_SQLITE

# Kept in code (not read from disk) so it always ships with the serverless function.
# schema.sql at the project root is an identical copy for running by hand with psql.
_SCHEMA = """
CREATE TABLE IF NOT EXISTS sentinel_records (
  kind        TEXT NOT NULL,
  name        TEXT NOT NULL,
  data        TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (kind, name)
);

CREATE TABLE IF NOT EXISTS sentinel_audit (
  id         BIGSERIAL PRIMARY KEY,
  ts         TEXT NOT NULL,
  event      TEXT NOT NULL,
  ip         TEXT,
  payload    TEXT NOT NULL,
  prev_hash  CHAR(64) NOT NULL,
  row_hash   CHAR(64) NOT NULL
);
"""
if not PG:
    _SCHEMA = _SCHEMA.replace("BIGSERIAL PRIMARY KEY", "INTEGER PRIMARY KEY AUTOINCREMENT").replace(
        "CHAR(64)", "TEXT")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Conn:
    def __init__(self, raw):
        self.raw = raw

    def execute(self, sql, params=()):
        if not PG:
            sql = sql.replace("%s", "?")
        return self.raw.execute(sql, params)

    def one(self, sql, params=()):
        row = self.execute(sql, params).fetchone()
        return dict(row) if row else None

    def all(self, sql, params=()):
        return [dict(r) for r in self.execute(sql, params).fetchall()]


@contextmanager
def conn():
    if PG:
        import psycopg
        from psycopg.rows import dict_row
        # prepare_threshold=None keeps this safe behind a pooled (pgbouncer) endpoint.
        raw = psycopg.connect(config.DATABASE_URL, connect_timeout=config.DB_TIMEOUT,
                              row_factory=dict_row, prepare_threshold=None)
    else:
        Path(config.SQLITE_PATH).parent.mkdir(parents=True, exist_ok=True)
        raw = sqlite3.connect(config.SQLITE_PATH, timeout=10)
        raw.row_factory = sqlite3.Row
    try:
        yield Conn(raw)
        raw.commit()
    except Exception:
        raw.rollback()
        raise
    finally:
        raw.close()


# ------------------------------------------------------------------ schema
_ready = False


def ensure_ready():
    """Create the tables, once per process. Every statement is idempotent."""
    global _ready
    if _ready:
        return
    with conn() as c:
        for stmt in (s.strip() for s in _SCHEMA.split(";")):
            if stmt:
                c.execute(stmt)
    _ready = True


# ------------------------------------------------------------------ records
def get_record(c, kind, name):
    row = c.one("SELECT data FROM sentinel_records WHERE kind = %s AND name = %s", (kind, name))
    return json.loads(row["data"]) if row else None


def put_record(c, kind, name, data):
    c.execute(
        "INSERT INTO sentinel_records (kind, name, data, updated_at) VALUES (%s, %s, %s, %s) "
        "ON CONFLICT (kind, name) DO UPDATE SET data = EXCLUDED.data, updated_at = EXCLUDED.updated_at",
        (kind, name, json.dumps(data), now()),
    )


def delete_record(c, kind, name):
    c.execute("DELETE FROM sentinel_records WHERE kind = %s AND name = %s", (kind, name))
