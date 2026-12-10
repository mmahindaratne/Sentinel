-- Postgres schema. Sentinel also applies this automatically on first request
-- (every statement is idempotent), so running it by hand is optional:
--   psql "$DATABASE_URL" -f schema.sql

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
