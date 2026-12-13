-- Brazen Stellar Relayer PostgreSQL Schema (Migration 001)

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  payer TEXT NOT NULL,
  recipient TEXT NOT NULL,
  amount TEXT NOT NULL,
  from_chain_id INTEGER NOT NULL,
  to_chain_id INTEGER NOT NULL,
  created_at BIGINT NOT NULL,
  source_tx_hash TEXT,
  dest_tx_hash TEXT,
  explanation TEXT,
  error TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payments_created_at ON payments (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_payer ON payments (payer);
CREATE INDEX IF NOT EXISTS idx_payments_recipient ON payments (recipient);
CREATE INDEX IF NOT EXISTS idx_payments_state ON payments (state);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  key TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  decision_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS indexed_events (
  event_id TEXT PRIMARY KEY,
  chain_id INTEGER NOT NULL,
  contract_id TEXT NOT NULL,
  ledger INTEGER NOT NULL,
  tx_hash TEXT NOT NULL,
  topic JSONB NOT NULL,
  value TEXT NOT NULL,
  indexed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_indexed_events_contract_ledger
  ON indexed_events (chain_id, contract_id, ledger DESC);

CREATE TABLE IF NOT EXISTS indexer_cursors (
  chain_id INTEGER NOT NULL,
  contract_id TEXT NOT NULL,
  last_ledger INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (chain_id, contract_id)
);
