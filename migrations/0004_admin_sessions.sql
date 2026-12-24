-- Apply only after approval to the selected environment. No application records are changed.
-- Stores only an HMAC-derived session key, not the bearer token.
CREATE TABLE IF NOT EXISTS assistance_admin_sessions (
  session_key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL CHECK (expires_at > 0)
);
CREATE INDEX IF NOT EXISTS assistance_admin_sessions_expiry
  ON assistance_admin_sessions(expires_at);
