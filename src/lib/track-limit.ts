import type { D1Database } from "@cloudflare/workers-types";
import { COSTLY_CARRIERS, validTrackingNumber } from "@/carriers/validate";
import { LIMITS, take } from "./rate-limit";

// Carriers where one lookup costs the operator more than a fetch. DTDC goes
// through the tracking relay, which solves a captcha (several tries of image
// decrypt + OCR, then four requests to DTDC) from the operator's own
// connection for every single lookup. The track API and the track page are
// open to anyone, so without a cap a script could keep that machine busy and
// get its address blocked by DTDC, which would end DTDC tracking for everyone.
// India Post goes through the same relay and solves a captcha on
// indiapost.gov.in for every lookup, so it is capped the same way. Each
// carrier has its own budget per visitor.
//
// The poller is not limited here: it calls the carrier directly, on its own
// schedule and concurrency cap.
//
// The list itself is COSTLY_CARRIERS in carriers/validate.ts.

/**
 * Whether this visitor may make a public lookup of `carrierId` right now.
 * Always true for ordinary carriers. Never throws: with no database, or if the
 * counter can't be written, the lookup is allowed — tracking must not go down
 * because a rate-limit table did.
 *
 * A number that fails the carrier's format check is allowed without being
 * counted: the carrier rejects it before any request is made, so it costs
 * nothing and a typo shouldn't spend the visitor's budget.
 */
export async function allowPublicLookup(
  db: D1Database | null | undefined,
  carrierId: string,
  trackingNumber: string,
  ip: string,
): Promise<boolean> {
  const carrier = carrierId.toLowerCase();
  if (!COSTLY_CARRIERS.has(carrier)) return true;
  if (!db || !validTrackingNumber(carrier, trackingNumber)) return true;
  try {
    return await take(db, `track:${carrier}:ip:${ip}`, LIMITS.costlyLookupPerIp);
  } catch (err) {
    console.error("track lookup limit failed open", { error: err instanceof Error ? err.message : String(err) });
    return true;
  }
}

export const LOOKUP_LIMITED_MESSAGE = "Too many lookups from this connection. Please try again in a little while.";
