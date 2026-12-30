-- Is a courier answering right now? (src/lib/courier-health.ts) Drives the
-- "We can't reach ST Courier" strip. One row per courier that has ever failed;
-- fails is how many lookups in a row got no usable answer, 0 when healthy.
-- Nothing about who looked or which parcel.
CREATE TABLE IF NOT EXISTS courier_health (
  carrier TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  failing_since INTEGER,
  last_fail_at INTEGER
);
