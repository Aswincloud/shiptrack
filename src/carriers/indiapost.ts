import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, TrackOptions, carrierFetch, RELAY_CAPTCHA_TIMEOUT_MS } from "./types";
import { carryForwardStatus, overallStatus, isFailedAttempt, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber } from "./validate";

// India Post (indiapost.gov.in) publishes no public API. Its current site
// tracks through a Next.js server action (trackArticleWithCaptcha) gated by
// an image captcha, behind a WAF that answers Cloudflare with 502 - so,
// like DTDC, every lookup needs a captcha solve plus Indian egress, and
// both live in track-relay (relay/track-relay.py):
//
//   GET <relay>/indiapost/track?article=<ARTICLE>
//
// The relay replays the site's own flow (session, getTrackingToken server
// action, becaptcha image OCR'd with ddddocr, trackArticleWithCaptcha) and
// returns India Post's structured JSON untouched:
//
//   { booking_details: { article_number, article_type, booking_date,
//                        booking_office_name, booking_pin,
//                        destination_office_name, destination_pincode,
//                        destination_city, delivery_confirmed_on, ... },
//     tracking_details: [{ date, time, office, eventcode, event, remarks }],
//     del_status: { del_status } }
//
// tracking_details is newest-first. `date` is an ISO string stamped "Z" but
// the wall time in it (and the separate `time` field) is IST as printed on
// indiapost.gov.in, so timestamps are reformatted, never timezone-shifted.
//
// An unknown article still succeeds upstream with null booking_details
// fields and null tracking_details (del_status misleadingly says
// "Booked"), so not-found keys off the missing article number / scans,
// never del_status. The relay is configured exactly as for DTDC
// (TRACK_RELAY_*, falling back to TPC_RELAY_*); without it there is no
// direct path and the carrier fails with not_configured.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function mapStatus(text: string, code: string): ShipmentStatus {
  const t = text.toLowerCase();
  // India Post's own event code settles it, unless the text says outright that
  // the item was not delivered.
  if (code === "ITEM_DELIVERY" && !/undelivered|not delivered/.test(t)) return "delivered";
  if (isAwaitingPickup(t)) return "pending";
  // Before the delivered rule: "Item Not Delivered - Door Locked" used to read
  // as delivered, which ends the watch.
  if (isFailedAttempt(t)) return "exception";
  const outcome = deliveryOutcome(t);
  if (outcome) return outcome;
  if (t.includes("out for delivery") || t.includes("taken out for delivery")) return "out_for_delivery";
  if (t.includes("returned") || t.includes("return to")) return "returned";
  if (
    t.includes("undelivered") ||
    t.includes("not delivered") ||
    t.includes("retention") ||
    t.includes("customs") ||
    t.includes("held") ||
    t.includes("hold")
  ) {
    return "exception";
  }
  if (t.includes("booked") || t.includes("picked") || t.includes("pickup") || t.includes("pick up")) {
    return "picked_up";
  }
  if (
    t.includes("received") ||
    t.includes("recieved") ||
    t.includes("bagged") ||
    t.includes("invoiced") ||
    t.includes("dispatched") ||
    t.includes("dispatch") ||
    t.includes("transit") ||
    t.includes("forward") ||
    t.includes("arrived") ||
    t.includes("departed")
  ) {
    return "in_transit";
  }
  return "unknown";
}

// "2026-10-27T14:15:48Z" + "14:15:48" -> "27 Oct 2026 14:15:48"
function formatWhen(date: string, time: string | undefined): string {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return [date, time].filter(Boolean).join(" ");
  const [, year, month, day] = m;
  return `${day} ${MONTHS[Number(month) - 1] ?? month} ${year}${time ? ` ${time}` : ""}`;
}

interface IndiaPostScan {
  date?: unknown;
  time?: unknown;
  office?: unknown;
  eventcode?: unknown;
  event?: unknown;
}

function parseEvents(scans: IndiaPostScan[]): TrackingEvent[] {
  const events: TrackingEvent[] = [];
  for (const scan of scans) {
    if (typeof scan?.event !== "string" || typeof scan?.date !== "string") continue;
    events.push({
      timestamp: formatWhen(scan.date, typeof scan.time === "string" ? scan.time : undefined),
      status: mapStatus(scan.event, typeof scan.eventcode === "string" ? scan.eventcode : ""),
      location: typeof scan.office === "string" && scan.office ? scan.office : undefined,
      description: scan.event,
      rawCode: typeof scan.eventcode === "string" && scan.eventcode ? scan.eventcode : undefined,
    });
  }
  // India Post returns newest-first; callers require oldest-first.
  events.reverse();
  return carryForwardStatus(events);
}

function place(name: unknown, pin: unknown): string | undefined {
  if (typeof name !== "string" || !name) return undefined;
  return typeof pin === "string" && pin ? `${name}, ${pin}` : name;
}

export const indiapost: Carrier = {
  id: "indiapost",
  name: "India Post",
  async track(trackingNumber: string, opts?: TrackOptions): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim().toUpperCase();
    if (!validTrackingNumber("indiapost", cleaned)) {
      throw new CarrierError("Invalid India Post article number format.", "invalid_input", 400);
    }

    const relayUrl = opts?.relayUrl ?? opts?.tpcRelayUrl;
    const relaySecret = opts?.relaySecret ?? opts?.tpcRelaySecret;
    if (!relayUrl || !relaySecret) {
      throw new CarrierError("India Post tracking relay is not configured.", "not_configured", 503);
    }

    const url = `${relayUrl.replace(/\/$/, "")}/indiapost/track?article=${encodeURIComponent(cleaned)}`;
    const res = await carrierFetch("India Post", url, {
      method: "GET",
      headers: { Accept: "application/json, */*", "X-Relay-Secret": relaySecret },
      cache: "no-store",
    }, RELAY_CAPTCHA_TIMEOUT_MS);

    if (res.status === 429) throw new CarrierError("India Post rate-limited", "rate_limited", 429);
    if (res.status === 401) {
      throw new CarrierError("Tracking relay rejected the shared secret.", "not_configured", 503);
    }
    if (res.status === 503) {
      throw new CarrierError("India Post tracking relay is not configured.", "not_configured", 503);
    }
    if (!res.ok) {
      throw new CarrierError(`India Post upstream error via relay (${res.status})`, "upstream_error", 502);
    }

    let data: unknown;
    try {
      data = await res.json();
    } catch {
      throw new CarrierError("Unexpected India Post response.", "upstream_error", 502);
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      throw new CarrierError("Unexpected India Post response.", "upstream_error", 502);
    }
    const root = data as { booking_details?: unknown; tracking_details?: unknown };
    const booking =
      typeof root.booking_details === "object" && root.booking_details !== null
        ? (root.booking_details as Record<string, unknown>)
        : {};
    const scans = Array.isArray(root.tracking_details) ? (root.tracking_details as IndiaPostScan[]) : [];

    if (typeof booking.article_number !== "string" || !booking.article_number || scans.length === 0) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }

    const events = parseEvents(scans);
    if (events.length === 0) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }
    return {
      carrier: "indiapost",
      trackingNumber: cleaned,
      status: overallStatus(events),
      origin: place(booking.booking_office_name, booking.booking_pin),
      destination: place(booking.destination_office_name, booking.destination_pincode),
      events,
      fetchedAt: new Date().toISOString(),
      raw: { source: "track-relay", url },
    };
  },
};
