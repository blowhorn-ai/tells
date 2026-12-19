-- Shared results (blowhorn-ai/tells slice 1 of the shareable result page). One redacted copy per deliberate
-- "share this report" action, under an unguessable id, for 30 days. body is the allow-listed JSON built by
-- src/share.js and nothing else. No secondary index: the table stays small (a daily cap times the expiry) and
-- each index row would count against the D1 free write allowance.
CREATE TABLE IF NOT EXISTS shared_reports (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  body TEXT NOT NULL
);
