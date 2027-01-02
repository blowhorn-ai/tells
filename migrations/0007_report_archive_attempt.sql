-- An in-progress archive chunk. Keep its run IDs and object keys so opt-out
-- can wait for the write and an interrupted job can cancel it safely.
CREATE TABLE IF NOT EXISTS report_archive_attempt (
  slot INTEGER PRIMARY KEY CHECK (slot = 1),
  token TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  run_ids TEXT NOT NULL,
  object_keys TEXT NOT NULL,
  recovering INTEGER NOT NULL DEFAULT 0
);
