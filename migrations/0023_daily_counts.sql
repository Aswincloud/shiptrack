-- How much the site is used, as daily totals per courier (src/lib/counts.ts):
-- lookups that found a parcel or didn't, alerts asked for, switched on, sent.
--
-- Totals only. There is deliberately no column for a tracking number, an
-- account, an address or anything about the visitor, so a row can never be
-- traced back to a person or a parcel.
CREATE TABLE IF NOT EXISTS daily_counts (
  day TEXT NOT NULL,      -- YYYY-MM-DD, Indian time
  event TEXT NOT NULL,
  carrier TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, event, carrier)
) WITHOUT ROWID;
