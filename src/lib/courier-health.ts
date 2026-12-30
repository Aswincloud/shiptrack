import type { D1Database } from "@cloudflare/workers-types";
import type { CountEvent } from "./counts";

// Which couriers can't be reached right now, judged from the lookups people and
// the poller make anyway. While one is failing the poller also asks it about a
// known parcel on every run (workers/poller/courier-recheck.ts), so the notice
// goes away by itself even if nobody looks anything up.

/** Failures in a row before it is news. One slow answer isn't an outage. */
const MIN_FAILS = 3;
/** ...from the first to the latest, so one visitor pressing "Try again" isn't either. */
const MIN_SECONDS = 5 * 60;
/** With no lookup for this long we no longer know, so say nothing. */
const FRESH_SECONDS = 60 * 60;
/** Failed for long enough to say so, whether or not anyone has checked lately. */
const OUTAGE = `fails >= ${MIN_FAILS} AND last_fail_at - failing_since >= ${MIN_SECONDS}`;

export interface CourierDown {
  carrier: string;
  /** Unix seconds of the first failure. */
  since: number;
}

/**
 * Note how a lookup went, in the terms of counts.ts. "Not found" is an answer
 * too. `carrier` must be a registry id. Never throws: this must not break a lookup.
 */
export async function noteCourier(db: D1Database | null | undefined, event: CountEvent | null, carrier: string): Promise<void> {
  if (!db || !event) return;
  const now = Math.floor(Date.now() / 1000);
  try {
    if (event === "lookup_error" || event === "poll_error") {
      // The count runs until an answer, however far apart the failures are:
      // watches behind a captcha are the only ones asking, less and less often.
      await db
        .prepare(
          `INSERT INTO courier_health (carrier, fails, failing_since, last_fail_at) VALUES (?1, 1, ?2, ?2)
           ON CONFLICT(carrier) DO UPDATE SET
             failing_since = CASE WHEN fails = 0 THEN ?2 ELSE failing_since END, fails = fails + 1, last_fail_at = ?2`,
        )
        .bind(carrier, now)
        .run();
    } else {
      const was = await db.prepare(`SELECT fails FROM courier_health WHERE carrier = ?`).bind(carrier).first<{ fails: number }>();
      if (!was?.fails) return; // fine already: nothing to write
      await db.batch([
        // If that was an outage, it is over. Its watches have been waiting
        // longer after each failure, up to a day, so make those due on the next
        // run. Their last try got no answer, so moving its time back loses nothing.
        db
          .prepare(
            `UPDATE watches SET poll_failures = 0, last_polled_at = MIN(last_polled_at, ?2 - poll_interval_seconds)
              WHERE carrier = ?1 AND status = 'active' AND poll_failures > 0
                AND EXISTS (SELECT 1 FROM courier_health WHERE carrier = ?1 AND ${OUTAGE})`,
          )
          .bind(carrier, now),
        db.prepare(`UPDATE courier_health SET fails = 0, failing_since = NULL WHERE carrier = ?`).bind(carrier),
      ]);
    }
  } catch (err) {
    console.error("courier health not noted", { carrier, error: err instanceof Error ? err.message : String(err) });
  }
}

/** Couriers to tell visitors about. Empty when all is well, or when it can't be read. */
export async function couriersDown(db: D1Database | null | undefined): Promise<CourierDown[]> {
  if (!db) return [];
  const now = Math.floor(Date.now() / 1000);
  try {
    const res = await db
      .prepare(
        `SELECT carrier, failing_since AS since FROM courier_health WHERE ${OUTAGE} AND last_fail_at >= ? ORDER BY failing_since`,
      )
      .bind(now - FRESH_SECONDS)
      .all<CourierDown>();
    return res.results ?? [];
  } catch (err) {
    console.error("courier health not read", err instanceof Error ? err.message : err);
    return [];
  }
}
