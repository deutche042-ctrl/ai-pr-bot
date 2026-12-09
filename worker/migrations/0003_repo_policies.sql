CREATE TABLE IF NOT EXISTS repo_settings (
  repo TEXT PRIMARY KEY,
  review_enabled INTEGER NOT NULL DEFAULT 1,
  auto_review INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
