-- Apply only after approval to the selected environment.
CREATE TABLE IF NOT EXISTS assistance_admin_login_limits (
  bucket_key TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts > 0)
);
CREATE INDEX IF NOT EXISTS assistance_admin_login_limits_window
  ON assistance_admin_login_limits(window_start);

CREATE TABLE IF NOT EXISTS assistance_admin_totp_replay (
  credential_key TEXT PRIMARY KEY,
  last_counter INTEGER NOT NULL CHECK (last_counter >= 0)
);
