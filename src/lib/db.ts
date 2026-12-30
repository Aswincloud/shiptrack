import type { D1Database } from "@cloudflare/workers-types";

export interface WatchRow {
  // Wording of the newest recorded scan (from `events`). Only set by queries
  // that select it (listWatchesByUser); used for the dashboard status label.
  last_event_description?: string | null;
  id: string;
  user_id: string | null;
  email: string;
  carrier: string;
  tracking_number: string;
  label: string | null;
  status: "pending" | "active" | "cancelled" | "completed";
  last_known_status: string | null;
  last_event_hash: string | null;
  last_polled_at: number | null;
  estimated_delivery: string | null;
  // The watch's own WhatsApp recipient (guest WhatsApp watches). E.164 digits;
  // set together with phone_verified_at by the webhook when the sender's
  // "VERIFY <code>" arrives. See migrations/0015.
  phone: string | null;
  phone_verified_at: number | null;
  created_at: number;
  confirmed_at: number | null;
  completed_at: number | null;
  poll_interval_seconds: number;
  // Consecutive failed polls; drives the backoff in listDueWatches().
  poll_failures: number;
}

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  email_verified: number;
  resend_api_key: string | null;
  created_at: number;
  is_admin: number;
  name: string | null;
  // WhatsApp: linked number (E.164 digits), when it was linked, and whether
  // alerts are on. See migrations/0014_whatsapp.sql.
  phone: string | null;
  phone_verified_at: number | null;
  whatsapp_opt_in: number;
}

export interface PhoneVerificationRow {
  user_id: string;
  code: string;
  expires_at: number;
  created_at: number;
}

export interface AdminUserView {
  id: string;
  email: string;
  email_verified: number;
  is_admin: number;
  created_at: number;
  // Live count of this user's active watches.
  watch_count: number;
  // Lifetime count of watches the user has created; survives completion and purge.
  watches_created: number;
  // WhatsApp link state, straight from the users row.
  phone: string | null;
  phone_verified_at: number | null;
  whatsapp_opt_in: number;
}

// A watch with no owning account, as shown in the admin dashboard.
export interface AdminWatchRequestView {
  id: string;
  email: string; // '' for WhatsApp-only guest watches
  phone: string | null;
  carrier: string;
  tracking_number: string;
  label: string | null;
  status: WatchRow["status"];
  last_known_status: string | null;
  last_event_description: string | null;
  created_at: number;
  confirmed_at: number | null;
  last_polled_at: number | null;
  // Set when an admin hides the row from the requests list. Display-only.
  admin_hidden_at: number | null;
}

export interface OtpRow {
  email: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  created_at: number;
}

export interface NewWatch {
  id: string;
  email: string;
  carrier: string;
  trackingNumber: string;
  label?: string | null;
  userId?: string | null;
  pollIntervalSeconds?: number;
}

export const DEFAULT_POLL_INTERVAL_SECONDS = 15 * 60;
export const MIN_POLL_INTERVAL_SECONDS = 15 * 60;
export const MAX_POLL_INTERVAL_SECONDS = 12 * 60 * 60;

// Slack allowed when deciding whether a watch is due. The poller runs on a
// fixed */15 cron, and `last_polled_at` is stamped when a poll *finishes* — a
// few seconds into the tick. So the measured gap between two ticks is always a
// little under 900s, and a watch whose interval is exactly 900 would miss every
// other tick and run at 30 minutes instead of 15. Observed in production: ticks
// 886-900s apart, polls completing 3-5s in. 60s absorbs both, and stays well
// under one tick so nothing can be polled twice.
export const POLL_TICK_GRACE_SECONDS = 60;

// Backoff for watches whose polls keep failing. The effective interval is
// poll_interval_seconds * min(2^poll_failures, MAX_POLL_BACKOFF_MULTIPLIER), so
// at the 15-minute minimum a persistently failing watch settles at one fetch a
// day (96 * 15 min = 24 h) instead of hammering the carrier every tick.
export const MAX_POLL_BACKOFF_MULTIPLIER = 96;

// The multiplier alone only means "a day" at the 15-minute minimum. A watch
// set to check hourly would back off to 4 days, and one set to 12 hours to 48
// days — longer than DEAD_WATCH_SECONDS — so a carrier outage of a day or two
// left slow-interval watches silent for a week or more after it ended. The
// backed-off interval is therefore also capped at one day, or at the watch's
// own interval when that is longer (it never is today: the maximum is 12 h).
export const MAX_POLL_BACKOFF_SECONDS = 24 * 60 * 60;

// Exception to that backoff, for the case it fits worst: a watch registered
// *because* the carrier didn't know the number yet. Every poll fails until the
// shipment is ingested, so the plain doubling would be at 8h by the time it
// has been failing half a day and at the 24h cap after ~32h — turning "we'll
// tell you when it appears" into "some time the next day". While such a watch
// has never produced a scan and is younger than UNSCANNED_FAST_WINDOW_SECONDS,
// its effective interval is therefore capped at UNSCANNED_MAX_INTERVAL_SECONDS
// (or its own interval, if the owner picked something slower).
//
// The window is what keeps this honest: a number still missing after two days
// is far more likely mistyped than early, so past that the normal exponential
// cap takes over and the watch settles at one fetch a day until
// DEAD_WATCH_SECONDS retires it.
export const UNSCANNED_FAST_WINDOW_SECONDS = 48 * 60 * 60;
export const UNSCANNED_MAX_INTERVAL_SECONDS = 60 * 60;

// A watch that has never produced a single scan after this long is treated as
// dead (mistyped AWB, shipment never booked) and stops being polled.
export const DEAD_WATCH_SECONDS = 30 * 24 * 60 * 60;

// Ceiling on how many shipments one account can have in flight (pending +
// active). Bounds the mail a single account can generate and keeps one user
// from monopolising the poller, which handles 50 watches per 15-minute tick.
export const MAX_OPEN_WATCHES_PER_USER = 50;

// Caps for watches requested by signed-out visitors (user_id IS NULL). Every
// such request mails a confirmation link to an address nobody has proved they
// own, so the two limits below bound how much mail one address — and the site
// as a whole — can be made to send. Per-address stops one inbox being buried;
// the global hourly ceiling stops an address-enumeration run from turning
// ShipTrack into a mailer, at the cost of asking a legitimate visitor to come
// back later during a flood.
export const MAX_GUEST_WATCHES_PER_EMAIL_PER_DAY = 5;
export const MAX_GUEST_WATCHES_PER_HOUR = 30;
// Same idea for WhatsApp guest watches, keyed by the verified sender number.
// Enforced when the VERIFY message arrives, since that is when we learn it.
export const MAX_GUEST_WATCHES_PER_PHONE_PER_DAY = 5;

// How long a confirmation link (third-party or guest watch) stays valid. Shared
// by the routes that sign the token and by the guest duplicate check / sweep
// below, so "is this pending row still confirmable" has exactly one answer.
export const CONFIRM_TTL_SECONDS = 7 * 24 * 60 * 60;

// How many guest/operator watch requests the admin dashboard lists at once.
export const ADMIN_WATCH_REQUEST_LIMIT = 200;

// How long a WhatsApp link code stays valid once Settings hands it out. Long
// enough to switch apps and send; short enough that six digits never collide.
export const PHONE_LINK_TTL_SECONDS = 15 * 60;

// "Enter your number" one-time codes (migration 0016). TTL matches the
// shiptrack_verify template's own "Expires in 10 minutes." footer.
export const PHONE_OTP_TTL_SECONDS = 10 * 60;
export const PHONE_OTP_MAX_ATTEMPTS = 5;
export const PHONE_OTP_RESEND_COOLDOWN_SECONDS = 60;
// Each send is a billed message to a number nobody has proved they hold yet.
export const MAX_PHONE_OTP_SENDS_PER_USER_PER_DAY = 5;
export const MAX_PHONE_OTP_SENDS_PER_PHONE_PER_DAY = 5;
// Guest (signed-out) code sends: a billed message triggered by an anonymous
// visitor, so tighter per-IP and a site-wide hourly ceiling on top of the
// per-number limit above.
export const MAX_GUEST_OTP_SENDS_PER_IP_PER_DAY = 5;
export const MAX_GUEST_OTP_SENDS_PER_HOUR = 30;

export async function createWatch(db: D1Database, w: NewWatch): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const interval = w.pollIntervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS;
  const insert = db
    .prepare(
      `INSERT INTO watches (id, user_id, email, carrier, tracking_number, label, status, created_at, poll_interval_seconds)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .bind(w.id, w.userId ?? null, w.email, w.carrier, w.trackingNumber, w.label ?? null, now, interval);
  if (!w.userId) {
    await insert.run();
    return;
  }
  // Bump the owner's lifetime counter in the same transaction as the insert, so
  // the two can't drift apart if either statement fails.
  await db.batch([
    insert,
    db.prepare(`UPDATE users SET watches_created = watches_created + 1 WHERE id = ?`).bind(w.userId),
  ]);
}

export async function getWatch(db: D1Database, id: string): Promise<WatchRow | null> {
  const row = await db.prepare(`SELECT * FROM watches WHERE id = ?`).bind(id).first<WatchRow>();
  return row ?? null;
}

export async function getWatchForUser(
  db: D1Database,
  id: string,
  userId: string,
): Promise<WatchRow | null> {
  const row = await db
    .prepare(`SELECT * FROM watches WHERE id = ? AND user_id = ?`)
    .bind(id, userId)
    .first<WatchRow>();
  return row ?? null;
}

export async function listWatchesByUser(db: D1Database, userId: string): Promise<WatchRow[]> {
  const res = await db
    // The newest scan's wording rides along so the dashboard can label the
    // status the way the carrier put it; the poller writes it on every alert.
    .prepare(`SELECT watches.*, (SELECT description FROM events e WHERE e.watch_id = watches.id ORDER BY e.id DESC LIMIT 1) AS last_event_description FROM watches WHERE user_id = ? ORDER BY created_at DESC`)
    .bind(userId)
    .all<WatchRow>();
  return res.results ?? [];
}

// `email`, when given, makes the activation conditional on the watch still
// pointing at that address, so a confirm link can't activate a watch whose
// address changed between the caller's check and this write.
export async function confirmWatch(db: D1Database, id: string, email?: string): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const stmt =
    email === undefined
      ? db.prepare(`UPDATE watches SET status='active', confirmed_at=? WHERE id=? AND status='pending'`).bind(now, id)
      : db
          .prepare(`UPDATE watches SET status='active', confirmed_at=? WHERE id=? AND status='pending' AND lower(email)=?`)
          .bind(now, id, email.toLowerCase());
  const res = await stmt.run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function cancelWatch(db: D1Database, id: string): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE watches SET status='cancelled' WHERE id=? AND status != 'cancelled'`)
    .bind(id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// Count the watches an account has in flight. Pending rows count too: each one
// has already sent a confirmation email, so they're part of what the cap bounds.
export async function countOpenWatchesForUser(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM watches WHERE user_id = ? AND status IN ('pending','active')`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// An in-flight watch this address already has for the same shipment. Used to
// answer a repeat guest request with "we already emailed you" instead of
// sending the same confirmation link again.
//
// A pending row only counts while its link can still be clicked. Past
// CONFIRM_TTL_SECONDS the link is dead and nothing else can activate the row,
// so treating it as "open" would answer every retry with "already emailed you"
// and lock that address out of that shipment for good. Guest tokens are signed
// at creation, so created_at is the link's issue time.
// Confirmation links issued before this moment signed only the watch id, and
// the confirm route no longer accepts them. A pending guest row from before
// then can't be confirmed, so it mustn't count as "a link is already on its
// way" — a repeat request gets a fresh, address-bound link instead. Set a
// little after the deploy of the address-bound links (2026-11-25 00:00 UTC);
// a row created just before that gets one extra, harmless email.
export const ADDRESS_BOUND_CONFIRM_SINCE = 1795564800;

export async function findOpenGuestWatch(
  db: D1Database,
  email: string,
  carrier: string,
  trackingNumber: string,
  now: number,
): Promise<WatchRow | null> {
  const row = await db
    .prepare(
      `SELECT * FROM watches
       WHERE user_id IS NULL AND email = ? AND carrier = ? AND tracking_number = ?
         AND (status = 'active' OR (status = 'pending' AND created_at >= ?))
       ORDER BY created_at DESC
       LIMIT 1`,
    )
    .bind(email, carrier, trackingNumber, Math.max(now - CONFIRM_TTL_SECONDS, ADDRESS_BOUND_CONFIRM_SINCE))
    .first<WatchRow>();
  return row ?? null;
}

// The same question for a signed-in account: does it already have an in-flight
// watch for this shipment going to this address? Without it, pressing "Notify
// me" twice, or adding from the dashboard a shipment already watched from a
// track page, made a second active watch, and every scan then mailed the same
// inbox twice. A watch for a different address is not a duplicate: sending
// one shipment's alerts to two people is a legitimate thing to want.
//
// A pending row counts only while young enough that its link can still be
// good, as above, so a lapsed third-party request can simply be made again.
export async function findOpenWatchForUser(
  db: D1Database,
  userId: string,
  email: string,
  carrier: string,
  trackingNumber: string,
  now: number,
): Promise<WatchRow | null> {
  const row = await db
    .prepare(
      `SELECT * FROM watches
       WHERE user_id = ? AND lower(email) = ? AND carrier = ? AND tracking_number = ?
         AND (status = 'active' OR (status = 'pending' AND created_at >= ?))
       ORDER BY status = 'active' DESC, created_at DESC
       LIMIT 1`,
    )
    .bind(userId, email.toLowerCase(), carrier, trackingNumber, now - CONFIRM_TTL_SECONDS)
    .first<WatchRow>();
  return row ?? null;
}

// Move guest watches requested with this address into the account that owns
// it, and switch them on. Called once the account has proven the address
// (signup code, verified OAuth email, confirmed email change, or signing in to
// an account whose address was verified earlier): that proof is the same thing
// the guest confirmation link asks for, so a pending request needs no second
// click. Without this, someone who asked for alerts while signed out and then
// signed up kept a request stuck at "awaiting confirmation" and an empty
// dashboard.
//
// Skips expired pending requests (their link is dead and the sweep retires
// them), shipments the account already watches, and anything past the
// account's open-watch cap (newest requests first). Guest WhatsApp watches
// have email '' and never match. Returns the number adopted.
export async function adoptGuestWatches(
  db: D1Database,
  userId: string,
  email: string,
  now: number = Math.floor(Date.now() / 1000),
): Promise<number> {
  const address = email.trim().toLowerCase();
  if (!address) return 0;
  const since = now - CONFIRM_TTL_SECONDS;
  // One statement, so the room left under the cap is counted at the moment of
  // the write: two sign-ins racing can't each see "one slot left" and both
  // fill it. D1 runs each statement atomically, not a read followed by a write.
  // Among guest rows for the same shipment, only the newest is adopted.
  const eligible = (t: string) =>
    `${t}.user_id IS NULL AND ${t}.email != '' AND lower(${t}.email) = ?
     AND (${t}.status = 'active' OR (${t}.status = 'pending' AND ${t}.created_at >= ?))`;
  const res = await db
    .prepare(
      `UPDATE watches SET user_id = ?, status = 'active', confirmed_at = COALESCE(confirmed_at, ?)
       WHERE id IN (
         SELECT g.id FROM watches g
         WHERE ${eligible("g")}
           AND NOT EXISTS (
             SELECT 1 FROM watches o
             WHERE o.user_id = ? AND o.status IN ('pending','active')
               AND o.carrier = g.carrier AND o.tracking_number = g.tracking_number
           )
           AND NOT EXISTS (
             SELECT 1 FROM watches n
             WHERE ${eligible("n")}
               AND n.carrier = g.carrier AND n.tracking_number = g.tracking_number
               AND (n.created_at > g.created_at OR (n.created_at = g.created_at AND n.id > g.id))
           )
         ORDER BY g.created_at DESC
         LIMIT max(0, ? - (SELECT COUNT(*) FROM watches c WHERE c.user_id = ? AND c.status IN ('pending','active')))
       )`,
    )
    .bind(userId, now, address, since, userId, address, since, MAX_OPEN_WATCHES_PER_USER, userId)
    .run();
  return res.meta?.changes ?? 0;
}

/**
 * adoptGuestWatches for a user row, only when its address is verified. Never
 * throws: a failure here must not block signing in.
 */
export async function adoptGuestWatchesForUser(db: D1Database, userId: string): Promise<number> {
  try {
    const user = await getUserById(db, userId);
    if (!user || user.email_verified !== 1) return 0;
    const n = await adoptGuestWatches(db, user.id, user.email);
    if (n > 0) console.log(`adopted ${n} guest watch(es) into user ${user.id}`);
    return n;
  } catch (err) {
    console.error("adopt guest watches failed", { error: err instanceof Error ? err.message : String(err) });
    return 0;
  }
}

// Retire guest requests whose confirmation link expired unclicked. Nobody can
// activate them any more: this keeps the table from growing, gives the admin
// "watch requests" view an outcome instead of an eternal "pending", and backs
// up the age check in findOpenGuestWatch. Guest rows only — an owned watch
// parked at 'pending' by a PATCH got its link at PATCH time, not created_at,
// and its owner can re-save the address for a fresh link anyway.
export async function expireStalePendingGuestWatches(
  db: D1Database,
  now: number,
  ttlSeconds: number,
): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE watches SET status='cancelled'
       WHERE user_id IS NULL AND status='pending' AND created_at < ?`,
    )
    .bind(now - ttlSeconds)
    .run();
  return res.meta?.changes ?? 0;
}

// Guest WhatsApp watches whose link code expired before any message arrived.
// Their TTL is the code's (minutes), not the email link's (days): nothing was
// sent to anyone, so there is nothing to wait for. Also drops expired codes
// whose watch was cancelled some other way (CASCADE only fires on delete).
export async function expireUnclaimedGuestWhatsappWatches(
  db: D1Database,
  now: number,
  ttlSeconds: number,
): Promise<number> {
  const [cancelled] = await db.batch([
    db
      .prepare(
        `UPDATE watches SET status='cancelled'
         WHERE user_id IS NULL AND status='pending' AND email = '' AND phone IS NULL AND created_at < ?`,
      )
      .bind(now - ttlSeconds),
    db.prepare(`DELETE FROM watch_phone_verifications WHERE expires_at < ?`).bind(now),
  ]);
  return cancelled.meta?.changes ?? 0;
}

// --- Guest WhatsApp watches: link codes keyed by watch ---

export interface WatchPhoneVerificationRow {
  watch_id: string;
  code: string;
  expires_at: number;
  created_at: number;
}

export async function upsertWatchPhoneVerification(
  db: D1Database,
  watchId: string,
  code: string,
  expiresAt: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO watch_phone_verifications (watch_id, code, expires_at, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(watch_id) DO UPDATE SET
         code = excluded.code, expires_at = excluded.expires_at, created_at = excluded.created_at`,
    )
    .bind(watchId, code, expiresAt, now)
    .run();
}

export async function findWatchPhoneVerificationByCode(
  db: D1Database,
  code: string,
  now: number,
): Promise<WatchPhoneVerificationRow | null> {
  const row = await db
    .prepare(`SELECT * FROM watch_phone_verifications WHERE code = ? AND expires_at > ?`)
    .bind(code, now)
    .first<WatchPhoneVerificationRow>();
  return row ?? null;
}

export async function deleteWatchPhoneVerification(db: D1Database, watchId: string): Promise<void> {
  await db.prepare(`DELETE FROM watch_phone_verifications WHERE watch_id = ?`).bind(watchId).run();
}

/** True when a live link code — for a user OR a watch — already reads `code`. */
export async function linkCodeInUse(db: D1Database, code: string, now: number): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM phone_verifications WHERE code = ? AND expires_at > ?)
            + (SELECT COUNT(*) FROM watch_phone_verifications WHERE code = ? AND expires_at > ?) AS n`,
    )
    .bind(code, now, code, now)
    .first<{ n: number }>();
  return (row?.n ?? 0) > 0;
}

/**
 * Bind the sender's number to a pending guest watch and activate it in one
 * transaction: the inbound message is both proof of the number and the
 * opt-in for this shipment. Returns false if the watch was no longer pending.
 */
export async function linkWatchPhone(db: D1Database, watchId: string, phone: string): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const [upd] = await db.batch([
    db
      .prepare(
        `UPDATE watches SET phone = ?, phone_verified_at = ?, status = 'active', confirmed_at = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(phone, now, now, watchId),
    db.prepare(`DELETE FROM watch_phone_verifications WHERE watch_id = ?`).bind(watchId),
  ]);
  return (upd.meta?.changes ?? 0) > 0;
}

export async function findActiveGuestWatchForPhone(
  db: D1Database,
  phone: string,
  carrier: string,
  trackingNumber: string,
): Promise<WatchRow | null> {
  const row = await db
    .prepare(
      `SELECT * FROM watches
       WHERE user_id IS NULL AND phone = ? AND carrier = ? AND tracking_number = ? AND status = 'active'
       LIMIT 1`,
    )
    .bind(phone, carrier, trackingNumber)
    .first<WatchRow>();
  return row ?? null;
}

/** Guest watches this number has claimed since `since` (0 = ever). Cancelled/completed count. */
export async function countGuestWatchesForPhoneSince(db: D1Database, phone: string, since: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM watches WHERE user_id IS NULL AND phone = ? AND phone_verified_at >= ?`)
    .bind(phone, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** STOP from a number: retire every in-flight guest watch it holds. Returns how many. */
export async function cancelGuestWatchesForPhone(db: D1Database, phone: string): Promise<number> {
  const res = await db
    .prepare(
      `UPDATE watches SET status='cancelled'
       WHERE user_id IS NULL AND phone = ? AND status IN ('pending','active')`,
    )
    .bind(phone)
    .run();
  return res.meta?.changes ?? 0;
}

// Guest requests made for one address since `since` (unix seconds). Cancelled
// and completed rows count: they still cost the recipient an email.
export async function countGuestWatchesForEmailSince(
  db: D1Database,
  email: string,
  since: number,
): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM watches
       WHERE user_id IS NULL AND email = ? AND created_at >= ?`,
    )
    .bind(email, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Guest requests made site-wide since `since` (unix seconds).
export async function countGuestWatchesSince(db: D1Database, since: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM watches WHERE user_id IS NULL AND created_at >= ?`)
    .bind(since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// Watches with no owning account: requested by signed-out visitors from a
// track page, or registered by the operator's ADMIN_TOKEN curl flow. Nobody
// sees these on a dashboard of their own, so the admin view is the only place
// they surface.
export async function listWatchRequestsForAdmin(
  db: D1Database,
  limit: number = ADMIN_WATCH_REQUEST_LIMIT,
): Promise<AdminWatchRequestView[]> {
  const res = await db
    .prepare(
      `SELECT id, email, phone, carrier, tracking_number, label, status, last_known_status,
              (SELECT description FROM events e WHERE e.watch_id = watches.id ORDER BY e.id DESC LIMIT 1) AS last_event_description,
              created_at, confirmed_at, last_polled_at, admin_hidden_at
       FROM watches
       WHERE user_id IS NULL
       ORDER BY created_at DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<AdminWatchRequestView>();
  return res.results ?? [];
}

/** Hide or unhide a watch from the admin requests list. Display-only; never touches status. */
export async function setWatchAdminHidden(db: D1Database, id: string, hidden: boolean): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const res = await db
    .prepare(`UPDATE watches SET admin_hidden_at = ? WHERE id = ?`)
    .bind(hidden ? now : null, id)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

// Send a watch back to 'pending' — used when its notify address is repointed at
// someone else, so alerts stop until the new recipient confirms. Deliberately
// scoped to in-flight rows: a completed or cancelled watch must not be revived
// by an edit.
export async function setWatchPendingForUser(
  db: D1Database,
  id: string,
  userId: string,
): Promise<boolean> {
  const res = await db
    .prepare(
      `UPDATE watches SET status='pending', confirmed_at=NULL
       WHERE id=? AND user_id=? AND status IN ('pending','active')`,
    )
    .bind(id, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function cancelWatchForUser(
  db: D1Database,
  id: string,
  userId: string,
): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE watches SET status='cancelled' WHERE id=? AND user_id=? AND status != 'cancelled'`)
    .bind(id, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function updateWatchForUser(
  db: D1Database,
  id: string,
  userId: string,
  patch: {
    label?: string | null;
    email?: string;
    pollIntervalSeconds?: number;
    // Set when `email` is someone else's address: an in-flight watch goes back
    // to 'pending' in the same statement that changes the address, so there is
    // never a moment where the watch is active and pointed at an inbox that
    // hasn't confirmed. Done as two statements, a poll landing between them
    // would have mailed the new address. Completed/cancelled rows keep their
    // status, as in setWatchPendingForUser().
    parkUntilConfirmed?: boolean;
  },
): Promise<boolean> {
  const fields: string[] = [];
  const values: (string | number | null)[] = [];
  if (patch.parkUntilConfirmed) {
    // SQLite evaluates every SET expression against the row as it was, so both
    // CASEs see the old status.
    fields.push("confirmed_at = CASE WHEN status IN ('pending','active') THEN NULL ELSE confirmed_at END");
    fields.push("status = CASE WHEN status IN ('pending','active') THEN 'pending' ELSE status END");
  }
  if (patch.label !== undefined) {
    fields.push("label = ?");
    values.push(patch.label);
  }
  if (patch.email !== undefined) {
    fields.push("email = ?");
    values.push(patch.email);
  }
  if (patch.pollIntervalSeconds !== undefined) {
    fields.push("poll_interval_seconds = ?");
    values.push(patch.pollIntervalSeconds);
  }
  if (fields.length === 0) return false;
  values.push(id, userId);
  const res = await db
    .prepare(`UPDATE watches SET ${fields.join(", ")} WHERE id = ? AND user_id = ?`)
    .bind(...values)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function listDueWatches(
  db: D1Database,
  now: number,
  batchSize: number,
): Promise<WatchRow[]> {
  // A watch is due when it's been longer than its own poll_interval_seconds
  // (less POLL_TICK_GRACE_SECONDS) since the last poll. Never-polled rows fire
  // immediately. The grace exists because the cron period and the shortest
  // allowed interval are both 15 minutes: without it, an interval of exactly
  // 900s lands just short on every tick and halves the real polling rate.
  //
  // Failing watches back off: the interval is multiplied by 2^poll_failures,
  // capped at MAX_POLL_BACKOFF_MULTIPLIER. SQLite has no POWER(), but it does
  // have a bit-shift, and 1 << 7 already exceeds the cap, so the inner MIN
  // keeps the shift bounded and the outer MIN applies the cap. The result is
  // then held to MAX_POLL_BACKOFF_SECONDS (or the watch's own interval), so a
  // slow-interval watch can't back off for weeks.
  //
  // A watch that has never scanned and is still inside its fast window is the
  // exception (see UNSCANNED_FAST_WINDOW_SECONDS): the backed-off interval is
  // clamped to UNSCANNED_MAX_INTERVAL_SECONDS, or to the watch's own interval
  // when the owner asked for something slower than that. Two-argument MIN/MAX
  // are SQLite's scalar forms, not the aggregates.
  const res = await db
    .prepare(
      `SELECT * FROM watches
       WHERE status='active'
         AND (last_polled_at IS NULL
              OR (? - last_polled_at) >=
                 CASE
                   WHEN last_known_status IS NULL
                        AND (? - COALESCE(confirmed_at, created_at)) < ?
                   THEN MIN(poll_interval_seconds * MIN(1 << MIN(poll_failures, 7), ?),
                            MAX(poll_interval_seconds, ?))
                   ELSE MIN(poll_interval_seconds * MIN(1 << MIN(poll_failures, 7), ?),
                            MAX(poll_interval_seconds, ?))
                 END - ?)
       ORDER BY last_polled_at ASC NULLS FIRST
       LIMIT ?`,
    )
    .bind(
      now,
      now,
      UNSCANNED_FAST_WINDOW_SECONDS,
      MAX_POLL_BACKOFF_MULTIPLIER,
      UNSCANNED_MAX_INTERVAL_SECONDS,
      MAX_POLL_BACKOFF_MULTIPLIER,
      MAX_POLL_BACKOFF_SECONDS,
      POLL_TICK_GRACE_SECONDS,
      batchSize,
    )
    .all<WatchRow>();
  return res.results ?? [];
}

export async function markPolled(
  db: D1Database,
  id: string,
  updates: {
    lastKnownStatus?: string;
    lastEventHash?: string;
    // Carrier's expected delivery date, verbatim. Only pass it when the carrier
    // actually returned one: omitting leaves the stored value alone, so a single
    // flaky scrape can't wipe a date we already know.
    estimatedDelivery?: string;
    // Shipment reached a terminal state (delivered/returned). Stops further
    // polling but is distinct from a user-initiated cancellation.
    complete?: boolean;
    // "ok" resets the failure counter, "failed" bumps it (and so the backoff).
    // "unreachable" means the courier had trouble, which says nothing about this
    // parcel: ask half as often, but never less because of it. Doubling here
    // left a parcel unchecked for hours after its courier was back.
    // Omit to leave the counter alone — e.g. the poller bundle doesn't know
    // the carrier yet, which is a deploy gap, not a carrier failure.
    pollOutcome?: "ok" | "failed" | "unreachable";
  } = {},
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  const fields: string[] = ["last_polled_at = ?"];
  const values: (string | number | null)[] = [now];
  if (updates.pollOutcome === "ok") {
    fields.push("poll_failures = 0");
  } else if (updates.pollOutcome === "failed") {
    fields.push("poll_failures = poll_failures + 1");
  } else if (updates.pollOutcome === "unreachable") {
    fields.push("poll_failures = MAX(poll_failures, 1)");
  }
  if (updates.lastKnownStatus !== undefined) {
    fields.push("last_known_status = ?");
    values.push(updates.lastKnownStatus);
  }
  if (updates.lastEventHash !== undefined) {
    fields.push("last_event_hash = ?");
    values.push(updates.lastEventHash);
  }
  if (updates.estimatedDelivery !== undefined) {
    fields.push("estimated_delivery = ?");
    values.push(updates.estimatedDelivery);
  }
  if (updates.complete) {
    fields.push("status = 'completed'");
    // Stamp completion time only on the transition (COALESCE keeps the original
    // if this watch was somehow re-polled while already completed).
    fields.push("completed_at = COALESCE(completed_at, ?)");
    values.push(now);
  }
  values.push(id);
  await db
    .prepare(`UPDATE watches SET ${fields.join(", ")} WHERE id = ?`)
    .bind(...values)
    .run();
}

// Permanently delete watches that completed (delivered/returned) longer ago than
// they are kept for, along with their events. A watch on an account and one
// requested by a guest are kept for different times (see src/lib/retention.ts).
// Returns the number removed.
export async function purgeDeliveredWatches(
  db: D1Database,
  now: number,
  keep: { accountSeconds: number; guestSeconds: number },
): Promise<number> {
  // Runs on every poll, so neither lookup may walk the year of parcels we keep:
  // the account one is bounded by idx_watches_completed, and the unary + sends
  // the guest one to idx_watches_user, which reads guest rows only.
  const stale = [
    { where: `user_id IS NOT NULL AND status = 'completed' AND completed_at <= ?`, cutoff: now - keep.accountSeconds },
    { where: `user_id IS NULL AND +status = 'completed' AND +completed_at <= ?`, cutoff: now - keep.guestSeconds },
  ];

  // Delete by condition, not by a list of ids: D1 allows 100 bound values per
  // statement, so a list fails once more than 100 parcels are due.
  // Events go explicitly: D1 doesn't enforce ON DELETE CASCADE unless
  // PRAGMA foreign_keys is on, which isn't guaranteed per-connection. The batch
  // is one transaction, so a watch never loses its history without going too.
  const results = await db.batch(
    stale.flatMap(({ where, cutoff }) => [
      db.prepare(`DELETE FROM events WHERE watch_id IN (SELECT id FROM watches WHERE ${where})`).bind(cutoff),
      db.prepare(`DELETE FROM watches WHERE ${where}`).bind(cutoff),
    ]),
  );
  return (results[1].meta?.changes ?? 0) + (results[3].meta?.changes ?? 0);
}

export async function recordEvent(
  db: D1Database,
  watchId: string,
  ev: { status: string; description?: string; location?: string; timestamp?: string },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO events (watch_id, status, description, location, timestamp, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(watchId, ev.status, ev.description ?? null, ev.location ?? null, ev.timestamp ?? null, now)
    .run();
}

// --- Users ---

export async function createUser(
  db: D1Database,
  u: { id: string; email: string; passwordHash: string },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO users (id, email, password_hash, email_verified, created_at)
       VALUES (?, ?, ?, 0, ?)`,
    )
    .bind(u.id, u.email, u.passwordHash, now)
    .run();
}

export async function getUserByEmail(db: D1Database, email: string): Promise<UserRow | null> {
  const row = await db
    .prepare(`SELECT * FROM users WHERE email = ?`)
    .bind(email)
    .first<UserRow>();
  return row ?? null;
}

export async function getUserById(db: D1Database, id: string): Promise<UserRow | null> {
  const row = await db.prepare(`SELECT * FROM users WHERE id = ?`).bind(id).first<UserRow>();
  return row ?? null;
}

// --- WhatsApp linking ---

export async function getUserByPhone(db: D1Database, phone: string): Promise<UserRow | null> {
  const row = await db.prepare(`SELECT * FROM users WHERE phone = ?`).bind(phone).first<UserRow>();
  return row ?? null;
}

/** Issue (or refresh) the user's outstanding link code. */
export async function upsertPhoneVerification(
  db: D1Database,
  userId: string,
  code: string,
  expiresAt: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO phone_verifications (user_id, code, expires_at, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         code = excluded.code,
         expires_at = excluded.expires_at,
         created_at = excluded.created_at`,
    )
    .bind(userId, code, expiresAt, now)
    .run();
}

export async function getPhoneVerification(db: D1Database, userId: string): Promise<PhoneVerificationRow | null> {
  const row = await db
    .prepare(`SELECT * FROM phone_verifications WHERE user_id = ?`)
    .bind(userId)
    .first<PhoneVerificationRow>();
  return row ?? null;
}

/** The unexpired verification a code belongs to, if any. */
export async function findPhoneVerificationByCode(
  db: D1Database,
  code: string,
  now: number,
): Promise<PhoneVerificationRow | null> {
  const row = await db
    .prepare(`SELECT * FROM phone_verifications WHERE code = ? AND expires_at > ?`)
    .bind(code, now)
    .first<PhoneVerificationRow>();
  return row ?? null;
}

export async function deletePhoneVerification(db: D1Database, userId: string): Promise<void> {
  await db.prepare(`DELETE FROM phone_verifications WHERE user_id = ?`).bind(userId).run();
}

/**
 * Bind a number to an account after its owner messaged us from it. A number
 * belongs to whoever last proved they hold the phone, so any other account
 * that had it is unlinked in the same transaction; the used code is consumed.
 */
export async function linkUserPhone(db: D1Database, userId: string, phone: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db
      .prepare(`UPDATE users SET phone = NULL, phone_verified_at = NULL, whatsapp_opt_in = 0 WHERE phone = ? AND id != ?`)
      .bind(phone, userId),
    db
      .prepare(`UPDATE users SET phone = ?, phone_verified_at = ?, whatsapp_opt_in = 1 WHERE id = ?`)
      .bind(phone, now, userId),
    db.prepare(`DELETE FROM phone_verifications WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM phone_otp_codes WHERE user_id = ?`).bind(userId),
  ]);
}

/** Toggle alerts. Refuses (returns false) unless a verified number is linked. */
export async function setWhatsappOptIn(db: D1Database, userId: string, on: boolean): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE users SET whatsapp_opt_in = ? WHERE id = ? AND phone IS NOT NULL AND phone_verified_at IS NOT NULL`)
    .bind(on ? 1 : 0, userId)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function unlinkUserPhone(db: D1Database, userId: string): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE users SET phone = NULL, phone_verified_at = NULL, whatsapp_opt_in = 0 WHERE id = ?`).bind(userId),
    db.prepare(`DELETE FROM phone_verifications WHERE user_id = ?`).bind(userId),
    db.prepare(`DELETE FROM phone_otp_codes WHERE user_id = ?`).bind(userId),
  ]);
}

// --- "Enter your number" one-time codes ---

export interface PhoneOtpRow {
  user_id: string;
  phone: string;
  code_hash: string;
  expires_at: number;
  attempts: number;
  created_at: number;
}

export async function upsertPhoneOtp(
  db: D1Database,
  userId: string,
  phone: string,
  codeHash: string,
  expiresAt: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO phone_otp_codes (user_id, phone, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, ?, 0, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         phone = excluded.phone, code_hash = excluded.code_hash, expires_at = excluded.expires_at,
         attempts = 0, created_at = excluded.created_at`,
    )
    .bind(userId, phone, codeHash, expiresAt, now)
    .run();
}

export async function getPhoneOtp(db: D1Database, userId: string): Promise<PhoneOtpRow | null> {
  const row = await db.prepare(`SELECT * FROM phone_otp_codes WHERE user_id = ?`).bind(userId).first<PhoneOtpRow>();
  return row ?? null;
}

/**
 * Spend one guess at the user's code, if any are left. One statement, so the
 * cap holds under parallel guesses: reading `attempts`, comparing and then
 * incrementing let a burst of requests all pass the comparison first.
 */
export async function claimPhoneOtpAttempt(db: D1Database, userId: string, max: number): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE phone_otp_codes SET attempts = attempts + 1 WHERE user_id = ? AND attempts < ?`)
    .bind(userId, max)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

export async function deletePhoneOtp(db: D1Database, userId: string): Promise<void> {
  await db.prepare(`DELETE FROM phone_otp_codes WHERE user_id = ?`).bind(userId).run();
}

export async function recordPhoneOtpSend(db: D1Database, userId: string, phone: string): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.prepare(`INSERT INTO phone_otp_sends (user_id, phone, created_at) VALUES (?, ?, ?)`).bind(userId, phone, now).run();
}

export async function countPhoneOtpSendsForUserSince(db: D1Database, userId: string, since: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM phone_otp_sends WHERE user_id = ? AND created_at >= ?`)
    .bind(userId, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function countAllPhoneOtpSendsSince(db: D1Database, since: number, prefix: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM phone_otp_sends WHERE user_id LIKE ? AND created_at >= ?`)
    .bind(`${prefix}%`, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// --- Guest WhatsApp one-time codes (migration 0018) ---

export interface GuestPhoneOtpRow {
  id: string;
  phone: string;
  carrier: string;
  tracking_number: string;
  label: string | null;
  code_hash: string;
  expires_at: number;
  attempts: number;
  created_at: number;
}

export async function getGuestPhoneOtp(db: D1Database, id: string): Promise<GuestPhoneOtpRow | null> {
  const row = await db.prepare(`SELECT * FROM guest_phone_otp_codes WHERE id = ?`).bind(id).first<GuestPhoneOtpRow>();
  return row ?? null;
}

export async function findGuestPhoneOtp(
  db: D1Database,
  phone: string,
  carrier: string,
  trackingNumber: string,
): Promise<GuestPhoneOtpRow | null> {
  const row = await db
    .prepare(
      `SELECT * FROM guest_phone_otp_codes WHERE phone = ? AND carrier = ? AND tracking_number = ?
       ORDER BY created_at DESC LIMIT 1`,
    )
    .bind(phone, carrier, trackingNumber)
    .first<GuestPhoneOtpRow>();
  return row ?? null;
}

export async function insertGuestPhoneOtp(db: D1Database, r: Omit<GuestPhoneOtpRow, "attempts" | "created_at">): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db.batch([
    db
      .prepare(`DELETE FROM guest_phone_otp_codes WHERE phone = ? AND carrier = ? AND tracking_number = ?`)
      .bind(r.phone, r.carrier, r.tracking_number),
    db
      .prepare(
        `INSERT INTO guest_phone_otp_codes (id, phone, carrier, tracking_number, label, code_hash, expires_at, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      )
      .bind(r.id, r.phone, r.carrier, r.tracking_number, r.label, r.code_hash, r.expires_at, now),
  ]);
}

/** claimPhoneOtpAttempt for a guest code. */
export async function claimGuestPhoneOtpAttempt(db: D1Database, id: string, max: number): Promise<boolean> {
  const res = await db
    .prepare(`UPDATE guest_phone_otp_codes SET attempts = attempts + 1 WHERE id = ? AND attempts < ?`)
    .bind(id, max)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Returns whether the code was still there, so a caller can use it exactly once. */
export async function deleteGuestPhoneOtp(db: D1Database, id: string): Promise<boolean> {
  const res = await db.prepare(`DELETE FROM guest_phone_otp_codes WHERE id = ?`).bind(id).run();
  return (res.meta?.changes ?? 0) > 0;
}

/** Create an active guest watch delivering to a verified WhatsApp number. */
export async function createVerifiedGuestWhatsappWatch(
  db: D1Database,
  w: { id: string; phone: string; carrier: string; trackingNumber: string; label: string | null },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO watches (id, user_id, email, phone, phone_verified_at, carrier, tracking_number, label, status, created_at, confirmed_at, poll_interval_seconds)
       VALUES (?, NULL, '', ?, ?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .bind(w.id, w.phone, now, w.carrier, w.trackingNumber, w.label, now, now, DEFAULT_POLL_INTERVAL_SECONDS)
    .run();
}

export async function countPhoneOtpSendsForPhoneSince(db: D1Database, phone: string, since: number): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM phone_otp_sends WHERE phone = ? AND created_at >= ?`)
    .bind(phone, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** Drop expired codes, and the send log and rate_events behind the limits once a day old. */
export async function purgeExpiredPhoneOtps(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare(`DELETE FROM phone_otp_codes WHERE expires_at < ?`).bind(now),
    db.prepare(`DELETE FROM guest_phone_otp_codes WHERE expires_at < ?`).bind(now),
    db.prepare(`DELETE FROM phone_otp_sends WHERE created_at < ?`).bind(now - 24 * 60 * 60),
    db.prepare(`DELETE FROM rate_events WHERE created_at < ?`).bind(now - 24 * 60 * 60),
  ]);
}

export async function markEmailVerified(db: D1Database, userId: string): Promise<void> {
  await db.prepare(`UPDATE users SET email_verified = 1 WHERE id = ?`).bind(userId).run();
}

/**
 * A provider has just proved this address belongs to the person signing in,
 * but the account was never verified — so whoever registered it (and set its
 * password) may not be them. Verify it and replace the password with the
 * OAuth-only sentinel in one statement, so a password planted by an attacker
 * who pre-registered the email stops working. The changed password also
 * changes the security stamp, signing out any session they held.
 */
export async function claimUnverifiedForOAuth(db: D1Database, userId: string, oauthOnlyHash: string): Promise<void> {
  await db
    .prepare(`UPDATE users SET email_verified = 1, password_hash = ? WHERE id = ? AND email_verified != 1`)
    .bind(oauthOnlyHash, userId)
    .run();
}

// Email change is now self-service (token-verified) via @aswincloud/auth/d1;
// the old admin-approval email_change_requests table is no longer read or
// written. The table itself is left in place (no destructive migration).

// Trim to 80 chars; empty becomes NULL so the user can clear their name.
export async function updateUserName(
  db: D1Database,
  userId: string,
  name: string | null,
): Promise<void> {
  const cleaned = name ? name.trim().slice(0, 80) : "";
  await db.prepare(`UPDATE users SET name = ? WHERE id = ?`).bind(cleaned || null, userId).run();
}

export async function updateUserPasswordHash(
  db: D1Database,
  userId: string,
  passwordHash: string,
): Promise<void> {
  await db
    .prepare(`UPDATE users SET password_hash = ? WHERE id = ?`)
    .bind(passwordHash, userId)
    .run();
}

export async function updateUserResendKey(
  db: D1Database,
  userId: string,
  key: string | null,
): Promise<void> {
  await db
    .prepare(`UPDATE users SET resend_api_key = ? WHERE id = ?`)
    .bind(key, userId)
    .run();
}

export async function updateUserEmail(
  db: D1Database,
  userId: string,
  newEmail: string,
): Promise<{ ok: boolean; conflict?: boolean }> {
  // Check for an existing user with this email first to give a friendly error
  // instead of a raw UNIQUE constraint failure.
  const existing = await db
    .prepare(`SELECT id FROM users WHERE email = ? AND id != ?`)
    .bind(newEmail, userId)
    .first<{ id: string }>();
  if (existing) return { ok: false, conflict: true };
  await db.prepare(`UPDATE users SET email = ? WHERE id = ?`).bind(newEmail, userId).run();
  return { ok: true };
}

export async function deleteUser(db: D1Database, userId: string): Promise<void> {
  // Watches cascade via the user_id FK; events cascade off watches.
  await db.prepare(`DELETE FROM users WHERE id = ?`).bind(userId).run();
}

export async function listAdminEmails(db: D1Database): Promise<string[]> {
  const res = await db
    .prepare(`SELECT email FROM users WHERE is_admin = 1 AND email_verified = 1`)
    .all<{ email: string }>();
  return (res.results ?? []).map((r) => r.email);
}

export async function countAdmins(db: D1Database): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM users WHERE is_admin = 1`)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function listAllUsersForAdmin(db: D1Database): Promise<AdminUserView[]> {
  const res = await db
    .prepare(
      `SELECT u.id, u.email, u.email_verified, u.is_admin, u.created_at, u.watches_created,
              u.phone, u.phone_verified_at, u.whatsapp_opt_in,
              COALESCE(COUNT(w.id), 0) AS watch_count
       FROM users u
       LEFT JOIN watches w ON w.user_id = u.id AND w.status = 'active'
       GROUP BY u.id
       ORDER BY u.created_at DESC`,
    )
    .all<AdminUserView>();
  return res.results ?? [];
}

export async function getUserByOAuthIdentity(
  db: D1Database,
  provider: string,
  providerUserId: string,
): Promise<UserRow | null> {
  const row = await db
    .prepare(
      `SELECT u.* FROM users u
       INNER JOIN oauth_identities o ON o.user_id = u.id
       WHERE o.provider = ? AND o.provider_user_id = ?`,
    )
    .bind(provider, providerUserId)
    .first<UserRow>();
  return row ?? null;
}

export async function linkOAuthIdentity(
  db: D1Database,
  args: { provider: string; providerUserId: string; userId: string; email?: string | null },
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO oauth_identities (provider, provider_user_id, user_id, email, created_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(provider, provider_user_id) DO UPDATE SET
         user_id = excluded.user_id,
         email = excluded.email`,
    )
    .bind(args.provider, args.providerUserId, args.userId, args.email ?? null, now)
    .run();
}

// --- OTP ---

export async function upsertOtp(
  db: D1Database,
  email: string,
  codeHash: string,
  expiresAt: number,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  await db
    .prepare(
      `INSERT INTO otp_codes (email, code_hash, expires_at, attempts, created_at)
       VALUES (?, ?, ?, 0, ?)
       ON CONFLICT(email) DO UPDATE SET
         code_hash = excluded.code_hash,
         expires_at = excluded.expires_at,
         attempts = 0,
         created_at = excluded.created_at`,
    )
    .bind(email, codeHash, expiresAt, now)
    .run();
}

export async function getOtp(db: D1Database, email: string): Promise<OtpRow | null> {
  const row = await db
    .prepare(`SELECT * FROM otp_codes WHERE email = ?`)
    .bind(email)
    .first<OtpRow>();
  return row ?? null;
}

export async function incrementOtpAttempts(db: D1Database, email: string): Promise<void> {
  await db
    .prepare(`UPDATE otp_codes SET attempts = attempts + 1 WHERE email = ?`)
    .bind(email)
    .run();
}

export async function deleteOtp(db: D1Database, email: string): Promise<void> {
  await db.prepare(`DELETE FROM otp_codes WHERE email = ?`).bind(email).run();
}
