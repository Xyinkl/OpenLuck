-- OpenLuck draw orders (Snowball integration).
-- Independent from the legacy OPENLUCK_KV lottery records: no old key is read,
-- written, migrated, or expired by this schema.

CREATE TABLE IF NOT EXISTS draws (
  id                   TEXT PRIMARY KEY,
  client_id            TEXT NOT NULL,
  idempotency_key      TEXT NOT NULL,
  payload_hash         TEXT NOT NULL,
  title                TEXT NOT NULL,
  total                INTEGER NOT NULL CHECK (total BETWEEN 2 AND 1000),
  count                INTEGER NOT NULL CHECK (count BETWEEN 1 AND total),
  target_block         INTEGER NOT NULL CHECK (target_block > 0),
  prize_slots_json     TEXT NOT NULL,
  prize_digest         TEXT NOT NULL,
  roster_digest        TEXT NOT NULL,
  rules_version        TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('pending', 'provisional', 'completed', 'failed')),
  chain_id             INTEGER NOT NULL CHECK (chain_id = 1),
  block_hash           TEXT,
  block_number         INTEGER,
  block_timestamp      INTEGER,
  winner_order_json    TEXT,
  winners_json         TEXT,
  assignments_json     TEXT,
  result_digest        TEXT,
  verified_at          TEXT,
  finalized_at         TEXT,
  created_at           TEXT NOT NULL,
  created_chain_height INTEGER NOT NULL,
  updated_at           TEXT NOT NULL,
  attempts             INTEGER NOT NULL DEFAULT 0,
  last_error           TEXT,
  verified_head        INTEGER,
  confirmations        INTEGER,
  finalized            INTEGER NOT NULL DEFAULT 0 CHECK (finalized IN (0, 1))
);

-- Strong idempotency: enforced by the database, not by a KV read-then-write.
CREATE UNIQUE INDEX IF NOT EXISTS draws_client_idempotency
  ON draws (client_id, idempotency_key);

CREATE INDEX IF NOT EXISTS draws_status_target
  ON draws (status, target_block);

CREATE INDEX IF NOT EXISTS draws_created_at
  ON draws (created_at);

-- Fixed-window request limiting for the authenticated create endpoint.
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  count        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_limits_window
  ON rate_limits (window_start);