import type { D1Database } from "@cloudflare/workers-types";
import { getWatch } from "../../src/lib/db";
import { EmailSendError } from "../../src/lib/email";
import { count } from "../../src/lib/counts";
import { emailResend } from "../../src/notifiers/email-resend";
import type { NotificationPayload, NotifierEnv } from "../../src/notifiers/types";

type Alert = Omit<NotificationPayload, "to" | "recipientName" | "watch" | "unsubscribeUrl">;

interface RetryRow {
  watch_id: string;
  id: string;
  email: string;
  old_status: string | null;
  new_status: string;
  description: string;
  location: string | null;
  scan_time: string | null;
  estimated_delivery: string | null;
  attempts: number;
  next_attempt_at: number;
  created_at: number;
}

const FIRST_RETRY_SECONDS = 15 * 60;
const MAX_RETRY_SECONDS = 4 * 60 * 60;
/** After this an alert is too old to be news, and the scan is on the tracking page anyway. */
export const GIVE_UP_SECONDS = 48 * 60 * 60;
const BATCH = 20;
/** Failures in a row that mean the mail provider is down, not one bad address. */
const STOP_AFTER_FAILURES = 3;
/** Resend allows about two requests a second, shared with everything else we send. */
const PAUSE_MS = 700;

/** Remember an alert whose email failed. A newer scan replaces an older one. */
export async function queueEmailRetry(db: D1Database, watch: { id: string; email: string }, a: Alert, now: number): Promise<void> {
  await db
    .prepare(
      // old_status is left as it was on a replacement: it is the last status
      // the reader was actually told about.
      `INSERT INTO email_retries
         (watch_id, id, email, old_status, new_status, description, location, scan_time, estimated_delivery, attempts, next_attempt_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
       ON CONFLICT(watch_id) DO UPDATE SET
         id = excluded.id, email = excluded.email, new_status = excluded.new_status, description = excluded.description, location = excluded.location,
         scan_time = excluded.scan_time, estimated_delivery = excluded.estimated_delivery,
         attempts = 0, next_attempt_at = excluded.next_attempt_at, created_at = excluded.created_at`,
    )
    .bind(
      watch.id,
      crypto.randomUUID(),
      watch.email,
      a.oldStatus,
      a.newStatus,
      a.event.description,
      a.event.location ?? null,
      a.event.timestamp || null,
      a.estimatedDelivery ?? null,
      now + FIRST_RETRY_SECONDS,
      now,
    )
    .run();
}

/** Forget an alert that was waiting when a newer one for the watch got through. */
export async function clearOlderRetry(db: D1Database, watchId: string, asOf: number): Promise<void> {
  await db.prepare(`DELETE FROM email_retries WHERE watch_id = ? AND created_at <= ?`).bind(watchId, asOf).run();
}

/** Remove exactly this alert, not one that replaced it while it was being sent. */
async function drop(db: D1Database, id: string): Promise<void> {
  await db.prepare(`DELETE FROM email_retries WHERE id = ?`).bind(id).run();
}

/**
 * Try waiting alert emails again. Returns how many went out. One at a time: the
 * mail provider limits requests per second, and a burst after an outage would
 * run straight into that.
 */
export async function retryFailedEmails(
  env: NotifierEnv & { DB: D1Database },
  now: number,
  unsubscribeUrlFor: (watchId: string) => Promise<string>,
  pauseMs = PAUSE_MS, // tests pass 0
): Promise<number> {
  await env.DB.prepare(`DELETE FROM email_retries WHERE created_at < ?`).bind(now - GIVE_UP_SECONDS).run();
  const due = await env.DB
    .prepare(`SELECT * FROM email_retries WHERE next_attempt_at <= ? ORDER BY next_attempt_at LIMIT ?`)
    .bind(now, BATCH)
    .all<RetryRow>();

  let sent = 0;
  let tried = 0;
  let failuresInARow = 0;
  for (const r of due.results ?? []) {
    // Take the row before sending, so an overlapping run can't mail it too.
    const wait = Math.min(FIRST_RETRY_SECONDS * 2 ** (r.attempts + 1), MAX_RETRY_SECONDS);
    const claim = await env.DB
      .prepare(`UPDATE email_retries SET attempts = attempts + 1, next_attempt_at = ? WHERE id = ? AND next_attempt_at = ?`)
      .bind(now + wait, r.id, r.next_attempt_at)
      .run();
    if ((claim.meta?.changes ?? 0) === 0) continue;

    const watch = await getWatch(env.DB, r.watch_id);
    const wanted =
      watch !== null &&
      // Still the address that agreed to this alert...
      watch.email === r.email &&
      // ...and not stopped, or finished with a different outcome since (a
      // courier's summary can complete a watch without a new scan).
      (watch.status === "active" || (watch.status === "completed" && watch.last_known_status === r.new_status));
    if (!wanted) {
      await drop(env.DB, r.id);
      continue;
    }
    if (tried++ > 0) await new Promise((done) => setTimeout(done, pauseMs));
    try {
      await emailResend.send(env, {
        to: watch.email,
        watch,
        oldStatus: r.old_status,
        newStatus: r.new_status,
        event: {
          timestamp: r.scan_time ?? "",
          status: r.new_status as Alert["event"]["status"],
          location: r.location ?? undefined,
          description: r.description,
        },
        estimatedDelivery: r.estimated_delivery,
        unsubscribeUrl: await unsubscribeUrlFor(watch.id),
      });
      await drop(env.DB, r.id);
      await count(env.DB, "email_sent", watch.carrier);
      sent++;
      failuresInARow = 0;
    } catch (err) {
      if (err instanceof EmailSendError && err.status === 429) {
        // Sending too fast says nothing about this alert: give the attempt
        // back and leave the rest for the next run.
        await env.DB
          .prepare(`UPDATE email_retries SET attempts = ?, next_attempt_at = ? WHERE id = ?`)
          .bind(r.attempts, now + FIRST_RETRY_SECONDS, r.id)
          .run();
        console.warn("email retries paused: the mail provider is rate-limiting");
        break;
      }
      await count(env.DB, "email_failed", watch.carrier);
      console.error(`email retry #${r.attempts + 1} failed for ${r.watch_id}:`, err instanceof Error ? err.message : err);
      if (++failuresInARow >= STOP_AFTER_FAILURES) break;
    }
  }
  return sent;
}
