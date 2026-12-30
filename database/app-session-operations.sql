-- Idempotent audit for explicitly requested app-user session resets.
-- No user identity, token, credential, membership or administrator session is stored here.
CREATE TABLE IF NOT EXISTS app_session_operations (
  operation_id VARCHAR(100) PRIMARY KEY,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  affected_accounts INTEGER NOT NULL CHECK (affected_accounts >= 0)
);
