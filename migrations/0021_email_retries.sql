-- Alert emails that couldn't be sent, to be tried again. The poller used to
-- log a failed send and mark the scan as handled, so an outage or an expired
-- key at the mail provider lost that alert for good, "Delivered" included.
--
-- One row per watch: if a newer scan arrives while one is waiting, it replaces
-- it, so nobody is told "out for delivery" after "delivered". The scan itself
-- is already in `events` and any WhatsApp message already went out; only the
-- email is repeated.
--
-- `email` is the address the alert was for. A completed watch can be repointed
-- without the new address confirming, so a retry only goes out while the watch
-- still has the address that had agreed to it.
CREATE TABLE IF NOT EXISTS email_retries (
  watch_id TEXT PRIMARY KEY,
  id TEXT NOT NULL,  -- new for each alert, so a finished send only removes its own row
  email TEXT NOT NULL,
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

-- A waiting alert goes with its watch, whichever way that is deleted (purge,
-- account deletion, admin).
CREATE TRIGGER IF NOT EXISTS email_retries_follow_watch AFTER DELETE ON watches
BEGIN
  DELETE FROM email_retries WHERE watch_id = OLD.id;
END;
