import type { D1Database } from "@cloudflare/workers-types";
import { getCarrier, listCarriers } from "../../src/carriers/registry";
import { CarrierError, trackOptionsFromEnv } from "../../src/carriers/types";
import { COSTLY_CARRIERS } from "../../src/carriers/validate";
import { listAdminEmails } from "../../src/lib/db";
import { sendEmail, selfCheckEmail, type EmailEnv } from "../../src/lib/email";
import { countsSince } from "../../src/lib/counts";
import { take } from "../../src/lib/rate-limit";

// Once a day, look up one known parcel per courier and ping the home relay,
// and mail the admins when something that worked stops working (and when it
// works again). Tests run on saved pages, so a courier changing its site breaks
// tracking without turning anything red; before this, the way to find out was
// to read the Worker logs or hear it from a user.
//
// Couriers behind the relay's captcha are never looked up here, since each
// lookup costs a solve. They are judged on the lookups people and watches made
// anyway: several errors and not one success since yesterday.
//
// The one thing this can't report is the mail provider being down, since the
// report goes out by email. It mentions alert emails left waiting once mail
// works again.

export type SelfCheckEnv = EmailEnv & Parameters<typeof trackOptionsFromEnv>[0] & { DB: D1Database };

interface CheckRow {
  name: string;
  tracking_number: string | null;
  failing_since: number | null;
  last_error: string | null;
  notified_at: number | null;
}

const RUN_AFTER_UTC_HOUR = 3; // 8:30 in India
const ONCE_PER_SECONDS = 23 * 60 * 60;
const REMIND_AFTER_SECONDS = 7 * 24 * 60 * 60;
const RELAY = "relay";
const USAGE = "usage:";
const USAGE_MIN_ERRORS = 3;

/** Same for a captcha courier, from its real lookups. Undefined: too few to tell. */
async function checkUsage(db: D1Database, id: string, now: number): Promise<string | null | undefined> {
  const rows = await countsSince(db, now, 2);
  const sum = (events: string[]) => rows.filter((r) => r.carrier === id && events.includes(r.event)).reduce((a, r) => a + r.n, 0);
  if (sum(["lookup_ok", "poll_ok"]) > 0) return null;
  const errors = sum(["lookup_error", "poll_error"]);
  if (errors < USAGE_MIN_ERRORS) return undefined;
  return `All ${errors} lookups since yesterday failed. The courier's site may have changed, or it may be refusing the relay.`;
}

/** Run the self-check if today's hasn't run yet. */
export async function dailySelfCheck(env: SelfCheckEnv, now: number): Promise<void> {
  if (new Date(now * 1000).getUTCHours() < RUN_AFTER_UTC_HOUR) return;
  if (!(await take(env.DB, "self-check", { max: 1, windowSec: ONCE_PER_SECONDS }))) return;
  await runSelfCheck(env, now);
}

/** Null when the courier answered with scans, else what went wrong in plain words. */
async function checkCarrier(env: SelfCheckEnv, id: string, trackingNumber: string): Promise<string | null> {
  const carrier = getCarrier(id);
  if (!carrier) return "This courier is not in the deployed version of the poller.";
  try {
    const r = await carrier.track(trackingNumber, trackOptionsFromEnv(env));
    return r.events.length > 0 ? null : "The lookup worked but returned no scans. The courier's page may have changed.";
  } catch (err) {
    if (err instanceof CarrierError && err.code === "not_found") {
      return "The sample parcel was not found. It may be too old, or the courier's page may have changed. Look it up on the courier's own site: if it is gone there too, replace the sample number.";
    }
    return err instanceof Error ? err.message : String(err);
  }
}

async function checkRelay(base: string): Promise<string | null> {
  try {
    const res = await fetch(`${base.replace(/\/$/, "")}/healthz`, { signal: AbortSignal.timeout(15_000) });
    const body = (await res.text()).trim();
    return res.ok && body === "ok" ? null : `The relay answered ${res.status}. Is the service running?`;
  } catch {
    return "The relay can't be reached. Is the home server or its tunnel down?";
  }
}

export async function runSelfCheck(
  env: SelfCheckEnv,
  now: number,
  pauseMs = 5000, // before the second try; tests pass 0
): Promise<{ broken: string[]; fixed: string[] }> {
  const db = env.DB;
  const relayUrl = env.TRACK_RELAY_URL ?? env.TPC_RELAY_URL;
  if (relayUrl) await db.prepare(`INSERT OR IGNORE INTO self_checks (name) VALUES (?)`).bind(RELAY).run();
  for (const id of COSTLY_CARRIERS) await db.prepare(`INSERT OR IGNORE INTO self_checks (name) VALUES (?)`).bind(USAGE + id).run();
  const rows = (await db.prepare(`SELECT name, tracking_number, failing_since, last_error, notified_at FROM self_checks`).all<CheckRow>()).results ?? [];

  const label = (name: string) =>
    name === RELAY ? "Home relay (TPC, DTDC, India Post)" : (getCarrier(name.replace(/^(carrier|usage):/, ""))?.name ?? name);

  const report: { name: string; title: string; problem: string; since: number }[] = [];
  const recovered: { name: string; title: string }[] = [];
  const checked = new Set<string>();

  await Promise.all(
    rows.map(async (row) => {
      const id = row.name.replace("carrier:", "");
      let probe: () => Promise<string | null | undefined>;
      if (row.name === RELAY) {
        // It was set up once (the row exists), so a missing address is a fault.
        probe = async () => (relayUrl ? checkRelay(relayUrl) : "The poller has no relay address set (TRACK_RELAY_URL or TPC_RELAY_URL).");
      } else if (row.name.startsWith(USAGE)) {
        probe = () => checkUsage(db, row.name.slice(USAGE.length), now);
      } else {
        if (!row.tracking_number || COSTLY_CARRIERS.has(id)) return;
        const sample = row.tracking_number;
        probe = () => checkCarrier(env, id, sample);
      }
      checked.add(id);
      let problem = await probe();
      if (problem === undefined) return; // no evidence either way
      if (problem && !row.name.startsWith(USAGE)) {
        // One slow answer isn't a broken courier.
        await new Promise((r) => setTimeout(r, pauseMs));
        problem = await probe();
      }
      if (problem) {
        // A new failure is reported even if an earlier one was: notified_at can
        // still hold the last incident's date when its "working again" mail
        // didn't go out.
        const since = row.failing_since ?? now;
        const notifiedAt = row.failing_since === null ? null : row.notified_at;
        await db
          .prepare(`UPDATE self_checks SET failing_since = ?, last_error = ?, checked_at = ?, notified_at = ? WHERE name = ?`)
          .bind(since, problem, now, notifiedAt, row.name)
          .run();
        console.warn(`self-check: ${row.name} failing: ${problem}`);
        if (notifiedAt === null || now - notifiedAt >= REMIND_AFTER_SECONDS) {
          report.push({ name: row.name, title: label(row.name), problem, since });
        }
      } else {
        // Only news if the failure had been reported. notified_at is cleared
        // after the mail goes out, so a failed send is retried tomorrow.
        if (row.notified_at !== null) recovered.push({ name: row.name, title: label(row.name) });
        await db
          .prepare(`UPDATE self_checks SET failing_since = NULL, last_error = NULL, last_ok_at = ?, checked_at = ? WHERE name = ?`)
          .bind(now, now, row.name)
          .run();
      }
    }),
  );

  if (report.length > 0 || recovered.length > 0) {
    const waiting = (await db.prepare(`SELECT COUNT(*) AS n FROM email_retries`).first<{ n: number }>())?.n ?? 0;
    const unchecked = listCarriers()
      .filter((c) => !COSTLY_CARRIERS.has(c.id) && !checked.has(c.id))
      .map((c) => c.name);
    const msg = selfCheckEmail({
      broken: report.map((r) => ({ title: r.title, problem: r.problem, days: Math.floor((now - r.since) / 86400) })),
      fixed: recovered.map((r) => r.title),
      unchecked,
      waitingEmails: waiting,
    });
    const admins = await listAdminEmails(db);
    let delivered = 0;
    for (const to of admins) {
      try {
        await sendEmail(env, { to, ...msg });
        delivered++;
      } catch (err) {
        console.error("self-check mail failed:", err instanceof Error ? err.message : err);
      }
    }
    // Not marked as told unless somebody was, so tomorrow's run tries again.
    if (delivered > 0) {
      for (const r of report) await db.prepare(`UPDATE self_checks SET notified_at = ? WHERE name = ?`).bind(now, r.name).run();
      for (const r of recovered) await db.prepare(`UPDATE self_checks SET notified_at = NULL WHERE name = ?`).bind(r.name).run();
    }
  }
  return { broken: report.map((r) => r.name), fixed: recovered.map((r) => r.name) };
}
