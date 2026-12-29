-- Alert emails that couldn't be sent, to be tried again. The poller used to
-- log a failed send and mark the scan as handled, so an outage or an expired
-- key at the mail provider lost that alert for good, "Delivered" included.
--
-- One row per watch: if a newer scan arrives while one is waiting, it replaces
-- it, so nobody is told "out for delivery" after "delivered". The scan itself
-- is already in `events` and any WhatsApp message already went out; only the
-- email is repeated. No address is stored: the retry uses the watch's current
-- one, and only while the watch is still active or completed.
CREATE TABLE IF NOT EXISTS email_retries (
  watch_id TEXT PRIMARY KEY,
  old_status TEXT,
  new_status TEXT NOT NULL,
  description TEXT NOT NULL,
  location TEXT,
  scan_time TEXT,
  estimated_delivery TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_email_retries_due ON email_retries(next_attempt_at);
