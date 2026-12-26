import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, carrierFetch } from "./types";
import { carryForwardStatus, overallStatus, stripTags, isFailedAttempt, hasStringFields, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber } from "./validate";

// Shree Maruti Courier (shreemaruti.com, Shree Maruti Integrated Logistics).
// Their /track-shipment/ page embeds an iframe from tracking.shreemaruti.com,
// a React app that reads a public JSON API (hosted by their logistics
// platform, Innofulfill/HubOps):
//
//   GET https://apis-hubops.innofulfill.com/tracking/v2/<AWB>
//
// No key. The app ships a reCAPTCHA component, but its site key is empty, so
// no captcha token is sent; it also appends an analytics `ctx` parameter that
// the API doesn't need. Rate limit (from its headers): 120 requests a minute.
// It answers from Cloudflare's network.
//
// Reply for a known AWB:
//
//   {"orderInformation":{"trackingId":"…","type":"COURIER","movement_type":"forward",
//      "sourceLocation":{"city":"VADODARA",…}, "destinationLocation":{"city":"BENGALURU",…},
//      "senderDetails":{…}, "receiverDetails":{…}, "pod_links":[…], …},
//    "statuses":[                                    // newest first
//      {"status":"delivered", "event":"WEEKLY DELIVERY", "location":"BENGALURU-MUTHANALLUR",
//       "statusTimestamp":1783501547000,             // epoch ms
//       "category":"DELIVERED", "subcategory":"Order has been delivered",
//       "dpDetails":{…}, …}, …]}
//
// An unknown AWB is HTTP 200 with `[]`.
//
// Privacy: the reply carries sender and receiver names and mobile numbers, the
// delivery agent's name and mobile (dpDetails), and proof-of-delivery photo
// links. None of it is copied into the result, which any visitor can fetch for
// any AWB. The booking scan's `location` is sometimes the sender's full street
// address; such locations are replaced with the origin city.

const TRACK_URL = "https://apis-hubops.innofulfill.com/tracking/v2";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Scan {
  status?: string;
  event?: string;
  location?: string;
  statusTimestamp?: number;
  category?: string;
  subcategory?: string;
}

interface Place {
  city?: string;
}

interface OrderInformation {
  sourceLocation?: Place;
  destinationLocation?: Place;
}

// Category is the platform's own classification; prefer it, then read text.
function mapStatus(category: string, text: string): ShipmentStatus {
  const c = category.toUpperCase();
  if (c === "DELIVERED") return "delivered";
  if (c === "OUT_FOR_DELIVERY") return "out_for_delivery";
  if (c.startsWith("RTO") || c.includes("RETURN")) return "returned";
  if (c.includes("UNDELIVERED") || c.includes("NDR") || c.includes("EXCEPTION") || c.includes("FAILED") || c.includes("LOST") || c.includes("DAMAGE")) {
    return "exception";
  }
  if (c === "IN_TRANSIT") return "in_transit";
  if (c === "PICKED_UP") return "picked_up";
  // "Order is ready to be dispatched" is logged at booking, before any
  // pickup: Shree Maruti's own tracker still reads "ready to be picked up".
  if (c === "ORDER_CONFIRMED" || c === "CREATED" || c === "READY_FOR_DISPATCH") return "pending";

  const t = text.toLowerCase();
  if (isAwaitingPickup(t)) return "pending";
  if (isFailedAttempt(t)) return "exception";
  if (t.includes("rto") || t.includes("return")) return "returned";
  const outcome = deliveryOutcome(t);
  if (outcome) return outcome;
  if (t.includes("out for delivery") || t.includes("out_for_delivery")) return "out_for_delivery";
  if (/undelivered|not delivered|cancel|lost|damage/.test(t)) return "exception";
  if (/in.?transit|inscan|outscan|hub|depart|arriv|dispatch/.test(t)) return "in_transit";
  // "Ready to be picked up" first, then a completed pickup ("picked up,
  // pickup confirmed"), then booking words.
  if (/ready/.test(t)) return "pending";
  if (/pick/.test(t)) return "picked_up";
  if (/confirm|creat|book/.test(t)) return "pending";
  return "unknown";
}

// "outscan_at_hub" -> "Outscan at hub"
function humanise(code: string): string {
  const s = code.replace(/[_-]+/g, " ").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
}

// A hub or branch name, not a street address. Booking scans sometimes carry
// the sender's full address ("G-1, R. G. Square, …, 390007, BARODA, …").
function placeOrNull(raw: string | undefined): string | undefined {
  const s = stripTags(raw ?? "");
  if (!s) return undefined;
  if (s.includes(",") || /\b\d{6}\b/.test(s) || s.length > 48) return undefined;
  return s;
}

function cityName(p: Place | undefined): string | undefined {
  const c = stripTags(p?.city ?? "");
  if (!c) return undefined;
  return c.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase());
}

// Epoch ms -> "06 Jul 2026 11:32" in IST. ISO-free on purpose: dates.ts reads
// this shape as IST, which is what it is.
function istDisplay(ms: number): string {
  const d = new Date(ms + 5.5 * 60 * 60 * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

export function parseShreeMarutiScans(scans: Scan[], originCity?: string): TrackingEvent[] {
  const rows = scans
    .map((s) => {
      const ms = typeof s.statusTimestamp === "number" && Number.isFinite(s.statusTimestamp) ? s.statusTimestamp : NaN;
      const sub = stripTags(s.subcategory ?? "");
      const description = sub || humanise(s.status ?? "") || humanise(s.event ?? "");
      return {
        ms,
        event: {
          timestamp: Number.isFinite(ms) ? istDisplay(ms) : "",
          status: mapStatus(s.category ?? "", `${s.status ?? ""} ${sub}`),
          location: placeOrNull(s.location) ?? originCityFor(s, originCity),
          description,
          rawCode: s.status || undefined,
        } as TrackingEvent,
      };
    })
    .filter((r) => r.event.description.length > 0);

  // Newest-first; callers want oldest-first. Booking scans share a timestamp,
  // so reverse first and sort stably.
  rows.reverse();
  if (rows.every((r) => Number.isFinite(r.ms))) rows.sort((a, b) => a.ms - b.ms);

  // The same scan is often logged twice under two status codes
  // (outscan_to_cp + outscan_at_hub); keep one per time + text + place.
  const seen = new Set<string>();
  const unique = rows.filter(({ event }) => {
    const k = `${event.timestamp}|${event.description}|${event.location ?? ""}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return carryForwardStatus(unique.map((r) => r.event));
}

// Only pre-dispatch scans fall back to the origin city; a later scan with an
// address-like location just has none.
function originCityFor(s: Scan, originCity: string | undefined): string | undefined {
  const c = (s.category ?? "").toUpperCase();
  return c === "ORDER_CONFIRMED" || c === "READY_FOR_DISPATCH" || c === "PICKED_UP" ? originCity : undefined;
}

export const shreemaruti: Carrier = {
  id: "shreemaruti",
  name: "Shree Maruti Courier",
  async track(trackingNumber: string): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim();
    if (!validTrackingNumber("shreemaruti", cleaned)) {
      throw new CarrierError("Invalid Shree Maruti AWB format.", "invalid_input", 400);
    }

    const res = await carrierFetch("Shree Maruti", `${TRACK_URL}/${encodeURIComponent(cleaned)}`, {
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
        Origin: "https://tracking.shreemaruti.com",
        Referer: "https://tracking.shreemaruti.com/",
      },
      cache: "no-store",
    });

    if (res.status === 429) throw new CarrierError("Shree Maruti rate-limited", "rate_limited", 429);
    if (res.status === 404) throw new CarrierError("Tracking number not found", "not_found", 404);
    if (!res.ok) throw new CarrierError(`Shree Maruti upstream error (${res.status})`, "upstream_error", 502);

    const body = (await res.json().catch(() => undefined)) as unknown;
    // Unknown AWB: an empty array.
    if (Array.isArray(body) && body.length === 0) throw new CarrierError("Tracking number not found", "not_found", 404);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      throw new CarrierError("Unexpected Shree Maruti response.", "upstream_error", 502);
    }

    const { orderInformation, statuses } = body as { orderInformation?: unknown; statuses?: unknown };
    const order = (orderInformation && typeof orderInformation === "object" && !Array.isArray(orderInformation) ? orderInformation : {}) as OrderInformation;
    const scans: unknown[] = Array.isArray(statuses) ? statuses : [];
    const scanOk = (s: unknown) =>
      hasStringFields(s, ["status", "event", "location", "category", "subcategory"]) &&
      ((s as Scan).statusTimestamp === undefined || typeof (s as Scan).statusTimestamp === "number");
    if (
      !scans.every(scanOk) ||
      (order.sourceLocation !== undefined && !hasStringFields(order.sourceLocation, ["city"])) ||
      (order.destinationLocation !== undefined && !hasStringFields(order.destinationLocation, ["city"]))
    ) {
      throw new CarrierError("Unexpected Shree Maruti response.", "upstream_error", 502);
    }

    const origin = cityName(order.sourceLocation);
    const events = parseShreeMarutiScans(scans as Scan[], origin);
    if (events.length === 0) throw new CarrierError("Tracking number not found", "not_found", 404);

    return {
      carrier: "shreemaruti",
      trackingNumber: cleaned,
      status: overallStatus(events),
      origin,
      destination: cityName(order.destinationLocation),
      events,
      fetchedAt: new Date().toISOString(),
      raw: { source: "api", url: TRACK_URL },
    };
  },
};
