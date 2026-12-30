import type { D1Database } from "@cloudflare/workers-types";
import type { NextRequest } from "next/server";

// Fixed-window rate limiting on D1 (migration 0020). Used on the endpoints an
// attacker would hammer: login, signup, forgot-password, OTP verify/resend and
// inbound WhatsApp VERIFY codes. A limit is (max events, window seconds) per
// key; the key names the limit and its subject, e.g. `login:ip:<ip>`.
//
// take() reserves a slot in one statement (INSERT ... SELECT ... WHERE count <
// max), so concurrent requests can't all slip under the limit. underLimit() +
// recordEvent() are for counting only failures (e.g. wrong passwords), where
// the check and the record are naturally separated by the attempt itself.

export interface Limit {
  max: number;
  windowSec: number;
}

export const LIMITS = {
  loginPerIp: { max: 20, windowSec: 15 * 60 },
  loginPerEmail: { max: 8, windowSec: 15 * 60 },
  sendPerEmail: { max: 3, windowSec: 60 * 60 }, // signup / forgot / resend
  sendPerIp: { max: 15, windowSec: 60 * 60 },
  verifyPerIp: { max: 20, windowSec: 15 * 60 },
  whatsappVerifyPerSender: { max: 10, windowSec: 60 * 60 },
  guestOtpRequestPerIp: { max: 30, windowSec: 60 * 60 }, // every request, sent or not
  // Signed-out "notify me" requests. The site-wide ceiling on these
  // (MAX_GUEST_WATCHES_PER_HOUR) is shared by every visitor, so without a
  // per-visitor share one client could spend all of it and lock everyone else
  // out of asking for alerts until the hour rolled over.
  guestWatchPerIp: { max: 10, windowSec: 60 * 60 },
  // Public lookups of a carrier whose every lookup costs the operator
  // something (see lib/track-limit.ts). Generous for a person checking their
  // parcels; far below what a script walking tracking numbers would want.
  costlyLookupPerIp: { max: 20, windowSec: 60 * 60 },
  // WhatsApp one-time codes: each send is a billed message. The routes also
  // count sends in phone_otp_sends for their cooldown and error messages, but
  // that count is read before the send is recorded, so a burst of parallel
  // requests all saw room. These are the same daily caps, taken atomically.
  whatsappOtpPerUser: { max: 5, windowSec: 24 * 60 * 60 },
  whatsappOtpPerPhone: { max: 5, windowSec: 24 * 60 * 60 },
  whatsappOtpPerGuestIp: { max: 5, windowSec: 24 * 60 * 60 },
  // Confirmation links mailed because a signed-in account pointed a watch at
  // an address that isn't its own. The cap on open watches doesn't bound
  // these: the same watch can be repointed over and over, and a watch can be
  // cancelled and requested again. Per address it is the guests' figure
  // (MAX_GUEST_WATCHES_PER_EMAIL_PER_DAY), counted across every account so
  // several accounts can't add up; per account it is far above what anyone
  // setting up alerts for family needs.
  watchConfirmPerAddress: { max: 5, windowSec: 24 * 60 * 60 },
  watchConfirmPerUser: { max: 20, windowSec: 60 * 60 },
} satisfies Record<string, Limit>;

/** Events for `key` in the current window. */
export async function countEvents(db: D1Database, key: string, windowSec: number): Promise<number> {
  const since = Math.floor(Date.now() / 1000) - windowSec;
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM rate_events WHERE key = ? AND created_at >= ?`)
    .bind(key, since)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

export async function recordEvent(db: D1Database, key: string): Promise<void> {
  await db
    .prepare(`INSERT INTO rate_events (key, created_at) VALUES (?, ?)`)
    .bind(key, Math.floor(Date.now() / 1000))
    .run();
}

/** True while `key` is under its limit. Doesn't record anything. */
export async function underLimit(db: D1Database, key: string, limit: Limit): Promise<boolean> {
  return (await countEvents(db, key, limit.windowSec)) < limit.max;
}

/**
 * Record one event for `key` and report whether it was allowed. Use for
 * actions that always count (sending an email). For counting only failures
 * (wrong passwords) use underLimit + recordEvent separately.
 */
export async function take(db: D1Database, key: string, limit: Limit): Promise<boolean> {
  const now = Math.floor(Date.now() / 1000);
  const res = await db
    .prepare(
      `INSERT INTO rate_events (key, created_at)
       SELECT ?, ? WHERE (SELECT COUNT(*) FROM rate_events WHERE key = ? AND created_at >= ?) < ?`,
    )
    .bind(key, now, key, now - limit.windowSec, limit.max)
    .run();
  return (res.meta?.changes ?? 0) > 0;
}

/**
 * Take from several limits, checking ALL of them before consuming ANY. A
 * request blocked by one limit (say its IP) then doesn't spend another (the
 * target address's budget) — otherwise a blocked attacker could still use up a
 * victim's email quota and stop their real reset emails.
 */
export async function takeAll(db: D1Database, limits: [key: string, limit: Limit][]): Promise<boolean> {
  for (const [key, limit] of limits) {
    if (!(await underLimit(db, key, limit))) return false;
  }
  for (const [key, limit] of limits) {
    if (!(await take(db, key, limit))) return false;
  }
  return true;
}

/**
 * Limit wrong guesses at a secret (a password) without a gap between the
 * check and the count. underLimit() followed, after a slow password hash, by
 * recordEvent() lets a burst of parallel guesses all read "under the limit"
 * before any of them is counted. This takes a slot in every limit up front,
 * atomically, and returns a release() to call when the guess turns out to be
 * right, so only failures stay counted. Null means a limit is already spent.
 */
export async function reserveAttempt(
  db: D1Database,
  limits: [key: string, limit: Limit][],
): Promise<(() => Promise<void>) | null> {
  for (const [key, limit] of limits) {
    if (!(await underLimit(db, key, limit))) return null;
  }
  const taken: string[] = [];
  const release = async () => {
    for (const key of taken) {
      await db
        .prepare(
          `DELETE FROM rate_events WHERE rowid IN
             (SELECT rowid FROM rate_events WHERE key = ? ORDER BY created_at DESC LIMIT 1)`,
        )
        .bind(key)
        .run();
    }
  };
  for (const [key, limit] of limits) {
    if (!(await take(db, key, limit))) {
      await release();
      return null;
    }
    taken.push(key);
  }
  return release;
}

/**
 * Whether `userId` may have one more watch-confirmation link mailed to
 * `email` (someone else's address) right now; takes the slot if so. Its own
 * keys, not the `send:email:` budget of sign-up and password-reset mail, so
 * an account can't use watches to block a stranger's reset emails.
 */
export function takeWatchConfirmation(db: D1Database, userId: string, email: string): Promise<boolean> {
  return takeAll(db, [
    [`watch-confirm:user:${userId}`, LIMITS.watchConfirmPerUser],
    [`watch-confirm:email:${email.toLowerCase()}`, LIMITS.watchConfirmPerAddress],
  ]);
}

export const WATCH_CONFIRM_LIMITED = {
  error: "rate_limited",
  message: "Too many confirmation emails have gone to that address or from your account. Try again later, or use your own address.",
} as const;

/** The two limits every password check shares: per targeted account and per caller. */
export function passwordGuessLimits(req: NextRequest | Request, email: string): [string, Limit][] {
  return [
    [`login:ip:${clientIp(req)}`, LIMITS.loginPerIp],
    [`login:email:${email.toLowerCase()}`, LIMITS.loginPerEmail],
  ];
}

/**
 * The caller's address as Cloudflare reports it, as a rate-limit subject. Only
 * cf-connecting-ip: unlike x-forwarded-for it's set by Cloudflare's edge and
 * can't be forged by the client.
 *
 * An IPv6 address is reduced to its /64. A single IPv6 customer is handed at
 * least a whole /64 (2^64 addresses) and can send each request from a
 * different one, so limiting per full address limits nothing; the /64 is the
 * closest thing IPv6 has to "one connection". IPv4 is returned unchanged.
 */
export function clientIp(req: NextRequest | Request): string {
  return clientIpFromHeaders(req.headers);
}

/** clientIp() for callers that hold only the headers (server components). */
export function clientIpFromHeaders(headers: { get(name: string): string | null }): string {
  const ip = (headers.get("cf-connecting-ip") || "").trim().toLowerCase();
  if (!ip) return "unknown";
  return ipv6Prefix64(ip) ?? ip;
}

/** "2001:db8:1:2:a:b:c:d" -> "2001:db8:1:2::/64". Null for anything that isn't plain IPv6. */
export function ipv6Prefix64(ip: string): string | null {
  // Not IPv6, or an IPv4-mapped form ("::ffff:1.2.3.4"): leave it as given.
  if (!ip.includes(":") || ip.includes(".")) return null;
  const halves = ip.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  const first = groups.slice(0, 4).map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16).toString(16) : null));
  if (first.includes(null)) return null;
  return `${first.join(":")}::/64`;
}

export const RATE_LIMITED = {
  error: "rate_limited",
  message: "Too many attempts. Please wait a few minutes and try again.",
} as const;
