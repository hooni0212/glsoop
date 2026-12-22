-- Service identities are deliberately separate from users/is_admin.
CREATE TABLE ops_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  scopes_json TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE ops_credentials (
  id TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES ops_accounts(id),
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_used_at TEXT
);
CREATE INDEX idx_ops_credentials_account ON ops_credentials(account_id);

-- No token, query, nickname, email, body, IP or user agent is stored here.
-- status=0 means an interrupted operation whose completion was not recorded.
CREATE TABLE ops_audit_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id TEXT NOT NULL,
  account_id INTEGER REFERENCES ops_accounts(id),
  credential_id TEXT REFERENCES ops_credentials(id),
  operation TEXT NOT NULL,
  target_user_id INTEGER,
  transport TEXT NOT NULL CHECK (transport IN ('rest', 'mcp', 'operator')),
  status INTEGER NOT NULL DEFAULT 0,
  code TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);
CREATE INDEX idx_ops_audit_created ON ops_audit_events(created_at, id);
CREATE INDEX idx_ops_audit_account ON ops_audit_events(account_id, created_at);
