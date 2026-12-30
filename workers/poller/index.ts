import type { D1Database, ScheduledController, ExecutionContext } from "@cloudflare/workers-types";
import {
  cancelWatch,
  listDueWatches,
  markPolled,
  recordEvent,
  purgeDeliveredWatches,
  expireStalePendingGuestWatches,
  expireUnclaimedGuestWhatsappWatches,
  getUserById,
  purgeExpiredPhoneOtps,
  CONFIRM_TTL_SECONDS,
  DEAD_WATCH_SECONDS,
  PHONE_LINK_TTL_SECONDS,
  type WatchRow,
} from "../../src/lib/db";
import { sendEmail, watchExpiredEmail } from "../../src/lib/email";
import { headline } from "../../src/lib/journey";
import { signToken } from "../../src/lib/tokens";
import { getCarrier } from "../../src/carriers/registry";
import { amazonLegacyTime } from "../../src/carriers/amazon";
import { emailResend } from "../../src/notifiers/email-resend";
import { whatsappMeta, shouldNotifyWhatsapp } from "../../src/notifiers/whatsapp";
import { CarrierError, trackOptionsFromEnv } from "../../src/carriers/types";
import { clearOlderRetry, queueEmailRetry, retryFailedEmails } from "./email-retry";
import { dailySelfCheck } from "./self-check";
import { recheckFailingCouriers } from "./courier-recheck";
import { noteCourier } from "../../src/lib/courier-health";
import { count, lookupFailure, purgeOldCounts } from "../../src/lib/counts";
import { ACCOUNT_KEEP_SECONDS, GUEST_KEEP_SECONDS } from "../../src/lib/retention";

interface Env {
  DB: D1Database;
  TOKEN_SECRET: string;
  RESEND_API_KEY: string;
  RESEND_FROM: string;
  APP_URL: string;
  DELHIVERY_API_TOKEN?: string;
  TRACK_RELAY_URL?: string;
  TRACK_RELAY_SECRET?: string;
  TPC_RELAY_URL?: string;
  TPC_RELAY_SECRET?: string;
  // WhatsApp alerts — optional; unset ⇒ never attempted.
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_TEMPLATE_NAME?: string;
  WHATSAPP_TEMPLATE_LANG?: string;
  WHATSAPP_TEMPLATE_HEADER_PARAM?: string;
  WHATSAPP_API_BASE?: string;
}

const BATCH_SIZE = 50;
// Simultaneous fetches per carrier. A tick used to fire every due watch at
// once — 50 parallel hits on one tracking page is exactly how the scrapers get
// rate-limited, and one 429 then fails every watch in the batch.
const MAX_CONCURRENCY_PER_CARRIER = 5;
const TERMINAL = new Set(["delivered", "returned"]);

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function unsubscribeUrlFor(env: Env, watchId: string): Promise<string> {
  const token = await signToken(env.TOKEN_SECRET, watchId, "unsubscribe");
  return `${env.APP_URL.replace(/\/$/, "")}/api/watches/unsubscribe?token=${encodeURIComponent(token)}`;
}

export async function processWatch(env: Env, w: WatchRow): Promise<void> {
  const carrier = getCarrier(w.carrier);
  if (!carrier) {
    // The poller is deployed separately from the web app (`npm run
    // deploy:poller`), so a carrier added to the registry is live on the site
    // while this worker still has the old bundle. That combination silently
    // stamps last_polled_at and leaves last_known_status null — the dashboard
    // shows "awaiting first scan" forever and no alerts fire. Log it loudly.
    console.warn(
      `watch ${w.id} references unknown carrier "${w.carrier}" — this poller bundle predates it; redeploy the poller.`,
    );
    await markPolled(env.DB, w.id);
    return;
  }

  // A watch that has never produced a scan after DEAD_WATCH_SECONDS is a
  // mistyped AWB or a shipment that was never booked. Stop polling it (as a
  // cancellation — the dashboard already renders that state) and tell the
  // owner once. Checked after the carrier lookup so a poller bundle that
  // merely predates the carrier can never retire a legitimate watch.
  const now = Math.floor(Date.now() / 1000);
  const since = w.confirmed_at ?? w.created_at;
  if (w.last_known_status === null && now - since >= DEAD_WATCH_SECONDS) {
    await expireDeadWatch(env, w);
    return;
  }

  let result;
  try {
    result = await carrier.track(w.tracking_number, trackOptionsFromEnv(env));
    await count(env.DB, "poll_ok", carrier.id);
    await noteCourier(env.DB, "poll_ok", carrier.id);
  } catch (err) {
    const code = err instanceof CarrierError ? err.code : "unknown";
    const failure = lookupFailure(code);
    if (failure === "lookup_error") await count(env.DB, "poll_error", carrier.id);
    await noteCourier(env.DB, failure, carrier.id);
    // A number the courier doesn't know backs off exponentially (up to 24h at
    // the 15-minute minimum) instead of being fetched every tick. A courier
    // that isn't answering only halves the pace: see markPolled().
    console.warn(
      `poll failed for ${w.id} (${w.carrier}/${w.tracking_number}): ${code}, backing off`,
    );
    await markPolled(env.DB, w.id, { pollOutcome: failure === "lookup_error" ? "unreachable" : "failed" });
    return;
  }

  // The carrier can revise the expected delivery date without adding a scan, so
  // refresh it on every successful poll rather than only on a status change.
  const eta = result.estimatedDelivery;

  const latest = result.events[result.events.length - 1];
  if (!latest) {
    // Some carriers (notably ST Courier) surface a terminal state through their
    // summary "Current Status" cell even when the scan timeline parses to zero
    // events — e.g. an older delivered shipment whose detailed scans the carrier
    // has since dropped. Only result.status carries it on this path, so run the
    // terminal check off that. Without it the watch stays 'active' forever: it
    // never moves to the dashboard's "Delivered" section and keeps polling.
    //
    // Don't store "unknown" as the status here: the never-scanned fast window
    // and the dead-watch check both key off last_known_status IS NULL, and the
    // dashboard reads NULL as "awaiting first scan". A carrier page with a
    // result panel but no scans yet (Blue Dart does this) would otherwise flip
    // the row to the string "unknown" and silently drop it out of all three.
    await markPolled(env.DB, w.id, {
      ...(result.status !== "unknown" ? { lastKnownStatus: result.status } : {}),
      estimatedDelivery: eta,
      complete: TERMINAL.has(result.status),
      pollOutcome: "ok",
    });
    return;
  }

  // The carrier's overall verdict (newest *known* scan, then its summary) is
  // what the API and site show; use the same thing here so the dashboard can't
  // disagree with the public track page. latest.status alone reads "unknown"
  // whenever the newest scan is a remark the carrier mapper doesn't recognise.
  const status = result.status !== "unknown" ? result.status : latest.status;

  const hash = await sha256Hex(`${latest.timestamp}|${latest.rawCode ?? ""}|${latest.description}`);

  // Amazon times switched from Amazon's zone-less string to ISO UTC (see
  // amazonTimeToIso). For a watch last hashed from the old string, the same
  // scan would hash differently and email its owner a "new" event. Recognise
  // that case, store the new hash silently, and carry on as "no new scan".
  if (hash !== w.last_event_hash && w.carrier === "amazon") {
    const legacy = amazonLegacyTime(latest.timestamp);
    if (legacy && (await sha256Hex(`${legacy}|${latest.rawCode ?? ""}|${latest.description}`)) === w.last_event_hash) {
      await markPolled(env.DB, w.id, { lastEventHash: hash, estimatedDelivery: eta, pollOutcome: "ok" });
      return;
    }
  }

  if (hash === w.last_event_hash) {
    // No new scan since last poll. Still re-affirm terminality so a watch that
    // reached a terminal status without ever being marked complete (a pre-fix
    // row, or one first seen via the no-event path above) self-heals instead of
    // polling indefinitely. markPolled only flips status when complete is true.
    // Likewise re-affirm the status itself, silently (no email): a mapper fix
    // that turns a stored "unknown" into "in_transit" should reach the
    // dashboard without waiting for the carrier to add a scan.
    await markPolled(env.DB, w.id, {
      estimatedDelivery: eta,
      complete: TERMINAL.has(status),
      pollOutcome: "ok",
      ...(status !== "unknown" && status !== w.last_known_status ? { lastKnownStatus: status } : {}),
    });
    return;
  }

  await recordEvent(env.DB, w.id, {
    status,
    description: latest.description,
    location: latest.location,
    timestamp: latest.timestamp,
  });

  const unsubscribeUrl = await unsubscribeUrlFor(env, w.id);

  // Email, when the watch has an address. A guest WhatsApp watch has email ''
  // (the column is NOT NULL) and nothing to mail.
  if (w.email) {
    const alert = {
      oldStatus: w.last_known_status,
      newStatus: status,
      headline: headline({ ...result, status }),
      event: latest,
      estimatedDelivery: eta ?? w.estimated_delivery,
    };
    let sent = false;
    try {
      await emailResend.send(
        { RESEND_API_KEY: env.RESEND_API_KEY, RESEND_FROM: env.RESEND_FROM, APP_URL: env.APP_URL },
        { to: w.email, watch: w, unsubscribeUrl, ...alert },
      );
      sent = true;
    } catch (err) {
      console.error(`notify failed for ${w.id}, will retry:`, err instanceof Error ? err.message : err);
    }
    await count(env.DB, sent ? "email_sent" : "email_failed", w.carrier);
    // The scan is marked as handled below either way (it is recorded, and
    // WhatsApp must not repeat), so a failed email is kept on its own list. If
    // even that can't be written this throws, before WhatsApp and before the
    // scan is marked, and the whole alert is done again on the next run.
    if (!sent) await queueEmailRetry(env.DB, w, alert, now);
    else {
      await clearOlderRetry(env.DB, w.id, now).catch((err) =>
        console.error(`clearing an old retry failed for ${w.id}:`, err instanceof Error ? err.message : err),
      );
    }
  }

  // WhatsApp: the watch's own verified number (guest WhatsApp watches) first,
  // else the owning account's linked, opted-in number. Milestones only, plus
  // the very first scan — the "it appeared" moment a not-found-yet watch is
  // for — since WhatsApp is billed per message and interrupts a phone.
  // Failure here must never affect the email or the poll bookkeeping.
  if (shouldNotifyWhatsapp(status, w.last_known_status === null) && env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN) {
    try {
      let to: string | null = null;
      let recipientName: string | null = null;
      if (w.phone && w.phone_verified_at) {
        to = w.phone;
      } else if (w.user_id) {
        const owner = await getUserById(env.DB, w.user_id);
        if (owner?.phone && owner.phone_verified_at && owner.whatsapp_opt_in === 1) {
          to = owner.phone;
          recipientName = owner.name;
        }
      }
      if (to) {
        await whatsappMeta.send(env, {
          to,
          recipientName,
          watch: w,
          oldStatus: w.last_known_status,
          newStatus: status,
          event: latest,
          estimatedDelivery: eta ?? w.estimated_delivery,
          unsubscribeUrl,
        });
        await count(env.DB, "whatsapp_sent", w.carrier);
      }
    } catch (err) {
      console.error(`whatsapp notify failed for ${w.id}:`, err instanceof Error ? err.message : err);
    }
  }

  const complete = TERMINAL.has(status);
  await markPolled(env.DB, w.id, {
    lastKnownStatus: status,
    lastEventHash: hash,
    estimatedDelivery: eta,
    complete,
    pollOutcome: "ok",
  });
}

async function expireDeadWatch(env: Env, w: WatchRow): Promise<void> {
  const days = Math.round(DEAD_WATCH_SECONDS / 86400);
  console.warn(`watch ${w.id} (${w.carrier}/${w.tracking_number}) has had no scan in ${days} days — retiring it`);
  // cancelWatch() is a no-op if the user cancelled it meanwhile; only mail on
  // the actual transition so nobody gets this twice.
  const changed = await cancelWatch(env.DB, w.id);
  if (!changed) return;
  // A WhatsApp-only watch has nobody to email, and a business-initiated
  // WhatsApp message would need its own template; the log line above is it.
  if (!w.email) return;
  try {
    const msg = watchExpiredEmail({
      appUrl: env.APP_URL.replace(/\/$/, ""),
      carrier: w.carrier,
      trackingNumber: w.tracking_number,
      label: w.label,
      days,
    });
    await sendEmail(
      { RESEND_API_KEY: env.RESEND_API_KEY, RESEND_FROM: env.RESEND_FROM, APP_URL: env.APP_URL },
      { to: w.email, ...msg },
    );
  } catch (err) {
    console.error(`expiry notice failed for ${w.id}:`, err instanceof Error ? err.message : err);
  }
}

// Run `fn` over `items` with at most `limit` in flight. Errors are the
// caller's to catch inside `fn`; a rejection here would only stall one lane.
async function runPool<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const item = items[next++];
      await fn(item);
    }
  });
  await Promise.allSettled(lanes);
}

export default {
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    const now = Math.floor(Date.now() / 1000);

    // Sweep delivered/returned watches we no longer keep. Best-effort —
    // a failure here must never block the polling run.
    ctx.waitUntil(
      purgeDeliveredWatches(env.DB, now, { accountSeconds: ACCOUNT_KEEP_SECONDS, guestSeconds: GUEST_KEEP_SECONDS })
        .then((n) => {
          if (n > 0) console.log(`purged ${n} delivered watches`);
        })
        .catch((e) => console.error("purge failed:", e instanceof Error ? e.message : e)),
    );

    // Retire guest requests whose confirmation link expired unclicked. Same
    // best-effort footing as the purge.
    ctx.waitUntil(
      expireStalePendingGuestWatches(env.DB, now, CONFIRM_TTL_SECONDS)
        .then((n) => {
          if (n > 0) console.log(`expired ${n} unconfirmed guest watches`);
        })
        .catch((e) => console.error("guest expiry sweep failed:", e instanceof Error ? e.message : e)),
    );
    // And guest WhatsApp watches whose link code lapsed before a message came.
    ctx.waitUntil(
      expireUnclaimedGuestWhatsappWatches(env.DB, now, PHONE_LINK_TTL_SECONDS)
        .then((n) => {
          if (n > 0) console.log(`expired ${n} unclaimed guest WhatsApp watches`);
        })
        .catch((e) => console.error("guest whatsapp expiry sweep failed:", e instanceof Error ? e.message : e)),
    );
    // Expired "enter your number" codes, and the send log once it is a day old.
    ctx.waitUntil(
      purgeExpiredPhoneOtps(env.DB, now).catch((e) =>
        console.error("phone otp sweep failed:", e instanceof Error ? e.message : e),
      ),
    );

    ctx.waitUntil(
      purgeOldCounts(env.DB, now).catch((e) => console.error("counts sweep failed:", e instanceof Error ? e.message : e)),
    );

    // Couriers and relay still working? Once a day; mails the admins if not.
    ctx.waitUntil(
      dailySelfCheck(env, now).catch((e) => console.error("self-check failed:", e instanceof Error ? e.message : e)),
    );

    // Is a courier that wasn't answering back? Clears the notice on the site.
    ctx.waitUntil(
      recheckFailingCouriers(env).catch((e) => console.error("courier recheck failed:", e instanceof Error ? e.message : e)),
    );

    // Alert emails that failed earlier, before this run's own, so an older
    // alert for a watch can't arrive after a newer one.
    try {
      const n = await retryFailedEmails(env, now, (id) => unsubscribeUrlFor(env, id));
      if (n > 0) console.log(`sent ${n} alert emails that had failed earlier`);
    } catch (e) {
      console.error("email retry failed:", e instanceof Error ? e.message : e);
    }

    const due = await listDueWatches(env.DB, now, BATCH_SIZE);
    if (due.length === 0) return;
    console.log(`polling ${due.length} watches`);

    // Carriers run in parallel with each other; within a carrier at most
    // MAX_CONCURRENCY_PER_CARRIER fetches are in flight at once.
    const byCarrier = new Map<string, WatchRow[]>();
    for (const w of due) {
      const group = byCarrier.get(w.carrier);
      if (group) group.push(w);
      else byCarrier.set(w.carrier, [w]);
    }
    const lanes = [...byCarrier.values()].map((group) =>
      runPool(group, MAX_CONCURRENCY_PER_CARRIER, (w) =>
        processWatch(env, w).catch((e) => console.error(`watch ${w.id}:`, e)),
      ),
    );
    ctx.waitUntil(Promise.allSettled(lanes).then(() => undefined));
  },
};
