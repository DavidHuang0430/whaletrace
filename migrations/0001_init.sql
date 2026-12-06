CREATE TABLE runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  kind TEXT NOT NULL,            -- cron | on_demand
  tier TEXT,
  status TEXT,                   -- ok | partial | error
  steps TEXT,                    -- JSON array of agent steps (plan/act/observe)
  calls TEXT,                    -- JSON array of API calls (endpoint, status, ms)
  summary TEXT
);
CREATE TABLE snapshots (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  created_at TEXT NOT NULL,
  api TEXT, endpoint TEXT,
  source_json TEXT,              -- endpoint, path, query, public URL (never the key)
  body TEXT                      -- trimmed response actually used
);
CREATE INDEX snapshots_created ON snapshots(created_at);
CREATE TABLE queue (
  mint TEXT PRIMARY KEY,
  pool TEXT, symbol TEXT, source TEXT,
  trending_rank INTEGER, trending_snap TEXT,
  discovered_at TEXT, last_processed_at TEXT
);
CREATE TABLE signals (
  mint TEXT PRIMARY KEY,
  symbol TEXT, verdict TEXT, score INTEGER, net_usd REAL,
  updated_at TEXT, run_id INTEGER,
  data TEXT                      -- full signal JSON incl. figures
);
CREATE TABLE briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  kind TEXT NOT NULL,            -- rolling | daily
  day TEXT,
  run_id INTEGER,
  sha256 TEXT,
  data TEXT
);
CREATE INDEX briefs_kind ON briefs(kind, created_at);
CREATE TABLE alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  mint TEXT, symbol TEXT, verdict TEXT, score INTEGER,
  headline TEXT, data TEXT
);
