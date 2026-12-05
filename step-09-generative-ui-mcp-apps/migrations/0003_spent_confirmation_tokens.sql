-- Single-use confirmation tokens for order creation.
CREATE TABLE IF NOT EXISTS spent_confirmation_tokens (
  org_id TEXT NOT NULL,
  jti TEXT NOT NULL,
  spent_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, jti)
);