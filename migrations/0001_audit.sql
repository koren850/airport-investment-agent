-- One row per /api/ask: who asked what, and how it went. Questions are cut to 1000 characters by the Worker.
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  email TEXT NOT NULL,
  question TEXT NOT NULL,
  lang TEXT,
  model TEXT,
  latency_ms INTEGER,
  outcome TEXT,
  steps INTEGER,
  tools TEXT
);
CREATE INDEX IF NOT EXISTS audit_ts ON audit (ts);
