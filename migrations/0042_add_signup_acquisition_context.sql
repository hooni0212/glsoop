ALTER TABLE pending_signups ADD COLUMN acquisition_context_json TEXT;

CREATE TABLE IF NOT EXISTS user_acquisition_contexts (
  user_id INTEGER PRIMARY KEY,
  anonymous_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  properties_json TEXT NOT NULL DEFAULT '{}',
  verified_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_user_acquisition_visitor
  ON user_acquisition_contexts(anonymous_id, session_id);
