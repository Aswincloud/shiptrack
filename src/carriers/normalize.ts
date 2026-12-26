import type { ShipmentStatus, TrackingEvent } from "./types";

// Carriers map scan text to a ShipmentStatus with keyword rules, and any scan
// they don't recognise ("Network Delay, Will Impact Delivery", "POD uploaded",
// a new phrase after a site redesign) lands as "unknown". If that scan is the
// newest one, the whole shipment used to read "unknown" in the API, the
// dashboard and the alert email — even though the parcel was plainly still in
// transit a scan earlier.
//
// carryForwardStatus() fills each unknown scan with the most recent known
// status before it (events are oldest-first), so an unmapped remark inherits
// the state the parcel was already in. overallStatus() then takes the newest
// known status, falling back to any carrier summary the caller has, and only
// says "unknown" when nothing at all could be read.
//
// Neither touches timestamp/description/rawCode, which is what the poller's
// last_event_hash is built from.

export function carryForwardStatus(events: TrackingEvent[]): TrackingEvent[] {
  let known: ShipmentStatus | null = null;
  return events.map((ev) => {
    if (ev.status !== "unknown") {
      known = ev.status;
      return ev;
    }
    return known ? { ...ev, status: known } : ev;
  });
}

export function overallStatus(
  events: TrackingEvent[],
  ...fallbacks: (ShipmentStatus | undefined | null)[]
): ShipmentStatus {
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].status !== "unknown") return events[i].status;
  }
  for (const f of fallbacks) {
    if (f && f !== "unknown") return f;
  }
  return "unknown";
}

// A delivery attempt that failed. Couriers word these many ways ("UD - Door
// Locked", "Consignee not available", "Delivery rescheduled", "Out of delivery
// area"), and when a mapper didn't recognise one, carryForwardStatus() gave it
// the previous scan's status — usually out_for_delivery — so a failed attempt
// kept reading "out for delivery". Every text-based mapper checks this first.
// Returns to origin are left to each mapper's own "returned" rule.
const FAILED_ATTEMPT = [
  "undelivered",
  "not delivered",
  "unable to deliver",
  "reschedul",
  "door lock",
  "premises closed",
  "not available",
  "not reachable",
  "attempt",
  "refused",
  "rejected",
  "out of delivery area",
  "misrout",
];

// Pickup booked or on its way, but the parcel not yet collected: "Pickup
// Employee Is Out To P/U Shipment" (Blue Dart), "Out For Pickup" / "Pickup
// Scheduled" (Shiprocket, Delhivery), "PickupScheduled" (Amazon codes). Every
// carrier's mapper used to send anything containing "pickup" to picked_up, so
// a watcher was told their parcel had been collected while the agent was
// still on the way. Callers check this first and report "pending".
//
// Compared on letters only, so spacing, case and camelCase codes don't matter.
// "P/U" is matched as a whole word on the raw text: squashed, "out to pu"
// would also match "Out To Pune Hub". "Ready for pickup" is deliberately left
// out: at the destination it means waiting for the consignee to collect.
const AWAITING_PICKUP = [
  "outforpickup",
  "outtopickup",
  "pickupscheduled",
  "pickuprescheduled",
  "pickupgenerated",
  "pickupregistered",
  "pickuprequest",
  "pickuppending",
  "pendingpickup",
  "pendingforpickup",
  "pickupawaited",
  "awaitingpickup",
  "pickupassigned",
  "pickupemployeeisout",
  "pickupfailed",
  "pickupnotdone",
  "pickupcancel",
  "pickupexception",
  "pickupattempt",
  "notpickedup",
  "readytobepicked",
];

export function isAwaitingPickup(text: string): boolean {
  const t = text.toLowerCase();
  // "Return pickup scheduled" / "RTO pickup" is the return leg, not a parcel
  // yet to be collected from the sender: leave it to the return rules.
  if (/\brto\b|return/.test(t)) return false;
  if (/\bout (?:to|for) p\/u\b/.test(t)) return true;
  const squashed = t.replace(/[^a-z]/g, "");
  return AWAITING_PICKUP.some((p) => squashed.includes(p));
}

// What a scan that uses the word "delivered" is actually reporting. Every
// mapper used to treat the bare word as the end of the journey, and
// "delivered" is terminal: the poller completes the watch and stops alerting.
// So each of these told a watcher their parcel had arrived when it hadn't:
//
//   "RTO Delivered", "Delivered back to shipper"   -> the return leg finished
//   "Shipment could not be delivered"              -> a failed attempt
//   "Will be delivered tomorrow", "Yet to be delivered" -> hasn't happened
//
// Returns "delivered" only for a delivery to the recipient, "returned" for a
// completed return, and null when the text doesn't report a delivery at all
// (leaving the mapper's other rules to read it).
//
// The return marker has to sit next to the verb. Scan text often carries a
// place or a name ("Delivered - Area : RTO", "Delivered at RTO Colony"), and
// a bare "rto" or "return" anywhere would turn those deliveries into returns.
const RETURN_LEG =
  /\b(?:rto|return(?:ed)?)\b[\s:,-]*(?:and )?delivered|delivered (?:back )?to (?:the )?(?:shipper|sender|origin|consignor|seller|merchant)\b|delivered back\b/;
// "be delivered" is always modal or future ("will be", "to be", "could not
// be"); a delivery that happened reads "delivered" or "has been delivered".
const NOT_DELIVERED = /undelivered|not delivered|\bbe delivered\b|not (?:yet )?been delivered|n't been delivered/;

export function deliveryOutcome(text: string): "delivered" | "returned" | null {
  const t = text.toLowerCase();
  if (!t.includes("delivered")) return null;
  if (RETURN_LEG.test(t)) return "returned";
  if (NOT_DELIVERED.test(t)) return null;
  return "delivered";
}

export function isFailedAttempt(text: string): boolean {
  const t = text.toLowerCase().trim();
  if (t.includes("rto") || t.includes("return")) return false;
  // ST Courier and others prefix undelivered scans with "UD", e.g.
  // "UD - for Consignee Rescheduled Delivery".
  if (/^ud\b/.test(t)) return true;
  // "Delivered after 2 attempts" is a delivery, not a failed one.
  if (deliveryOutcome(t) === "delivered") return false;
  // "Could not be delivered", "cannot be delivered", "unable to be delivered".
  if (/(?:not|n't|unable to) be delivered/.test(t)) return true;
  return FAILED_ATTEMPT.some((p) => t.includes(p));
}

// Named + numeric entities, decoded in ONE pass. Chaining replace() calls
// (first &amp; -> &, then &#39; -> ') double-unescapes: the literal text
// "&amp;#39;" in a page means &#39; to the reader, but a second pass turned it
// into an apostrophe. A single regex with a callback never re-scans its own
// output, so &amp;#39; -> &#39; and stops there. (CodeQL js/double-escaping.)
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(?:([a-z]+)|#(\d+)|#x([0-9a-f]+));/gi, (m, name?: string, dec?: string, hex?: string) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? m;
    const cp = dec ? parseInt(dec, 10) : parseInt(hex!, 16);
    if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff) return m;
    try {
      return String.fromCodePoint(cp);
    } catch {
      return m;
    }
  });
}

/**
 * Drop tags, decode entities, collapse whitespace. Shared by every HTML-scraping
 * carrier so they can't drift into subtly different (or unsafe) decoders.
 */
export function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}

/**
 * True when `v` is a plain object whose listed fields are each a string or
 * absent. Carriers check upstream JSON with this before parsing, so a changed
 * shape ({"title": 7}, null entries) becomes an upstream_error instead of a
 * TypeError and a generic 500.
 */
export function hasStringFields(v: unknown, keys: readonly string[]): boolean {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const o = v as Record<string, unknown>;
  return keys.every((k) => o[k] === undefined || o[k] === null || typeof o[k] === "string");
}
