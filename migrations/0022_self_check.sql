-- State for the poller's daily self-check (workers/poller/self-check.ts).
--
-- name: 'carrier:<id>' or 'relay'. Carrier rows are added by the operator with
-- a real tracking number that should keep resolving; they live here and not in
-- the repository because they are somebody's actual parcels. The relay row is
-- created on its own.
CREATE TABLE IF NOT EXISTS self_checks (
  name TEXT PRIMARY KEY,
  tracking_number TEXT,
  failing_since INTEGER,
  last_error TEXT,
  last_ok_at INTEGER,
  checked_at INTEGER,
  -- When the operator was last told about the current failure. NULL while
  -- healthy, or while a failure hasn't been successfully mailed yet.
  notified_at INTEGER
);
