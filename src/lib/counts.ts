import type { D1Database } from "@cloudflare/workers-types";

// Daily totals per courier, so the operator can tell "nobody visits" from
// "people look up parcels but don't turn on alerts", and see a courier failing.
// See migrations/0023_daily_counts.sql: totals only, nothing about who.

export type CountEvent =
  // Someone looked up a parcel (home page, share page or API).
  | "lookup_ok"
  | "lookup_not_found"
  | "lookup_error" // courier unreachable, or sent something we couldn't read
  // The poller checked a watch.
  | "poll_ok"
  | "poll_error"
  // Alerts: asked for, then switched on (confirmed by link or code, or at once
  // for an account's own address), then sent.
  | "alert_requested"
  | "alert_on"
  | "email_sent"
  | "email_failed"
  | "whatsapp_sent"
  // Switches between the two looks (lib/look.ts), with "site" for the courier.
  | "look_classic"
  | "look_new";

const KEEP_DAYS = 400;

/** The date in India, where the couriers and nearly all visitors are. */
export function indianDay(nowSec: number): string {
  return new Date((nowSec + 5.5 * 3600) * 1000).toISOString().slice(0, 10);
}

/**
 * Add one to today's total. `carrier` must be an id from the registry (or
 * "site" for something that isn't about a courier), never
 * text from a request, so the table can't be filled with junk. Never throws:
 * counting must not break the thing being counted.
 */
export async function count(db: D1Database | null | undefined, event: CountEvent, carrier: string): Promise<void> {
  if (!db) return;
  try {
    await db
      .prepare(`INSERT INTO daily_counts (day, event, carrier, n) VALUES (?, ?, ?, 1) ON CONFLICT(day, event, carrier) DO UPDATE SET n = n + 1`)
      .bind(indianDay(Math.floor(Date.now() / 1000)), event, carrier)
      .run();
  } catch (err) {
    console.error("count failed", { event, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Which total a failed lookup belongs to. Null for a mistyped number or a rate limit. */
export function lookupFailure(code: string): CountEvent | null {
  if (code === "not_found") return "lookup_not_found";
  if (code === "invalid_input" || code === "rate_limited" || code === "not_configured") return null;
  return "lookup_error";
}

export interface CountRow {
  event: CountEvent;
  carrier: string;
  n: number;
}

/** Totals per event and courier over the last `days` days, today included. */
export async function countsSince(db: D1Database, nowSec: number, days: number): Promise<CountRow[]> {
  const res = await db
    .prepare(`SELECT event, carrier, SUM(n) AS n FROM daily_counts WHERE day >= ? GROUP BY event, carrier`)
    .bind(indianDay(nowSec - (days - 1) * 86400))
    .all<CountRow>();
  return res.results ?? [];
}

export async function purgeOldCounts(db: D1Database, nowSec: number): Promise<void> {
  await db.prepare(`DELETE FROM daily_counts WHERE day < ?`).bind(indianDay(nowSec - KEEP_DAYS * 86400)).run();
}
