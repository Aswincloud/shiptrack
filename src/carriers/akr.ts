import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, carrierFetch } from "./types";
import { carryForwardStatus, overallStatus, stripTags, isFailedAttempt, hasStringFields, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber, normaliseTrackingNumber } from "./validate";

// AKR Express Parcel Service (akrexpress.com) publishes no developer API.
// Their tracking page (/track/) is a WordPress page whose script
// (wp-content/plugins/AKR/modules/tracking/assets/tracker.js) posts the LR
// number to admin-ajax — no nonce, no captcha — and we call it the same way:
//
//   POST https://akrexpress.com/wp-admin/admin-ajax.php
//   Content-Type: application/x-www-form-urlencoded
//   action=akr_lr_track&lr_number=<LR>
//
// LR numbers are one letter and 6-7 digits ("A3983104"); the page upper-cases
// the input and enforces /^[A-Z][0-9]{6,7}$/ before sending. Replies:
//
//   200 {"status":"success","data":{
//         "lrType":"TOPAY", "bookingStation":"Chennai Thousand Lights",
//         "destination":"Pondy Villiyanur", "bookedOn":"Wed 02/12/2026 · 11:25 AM",
//         "deliveryDay":"NA", "articles":1, "chargedWeight":30,
//         "currentStatus":"Present at Chennai Thousand Lights",
//         "status":"pending",            // "delivered" once delivered
//         "statusLabel":"…", "step":0,   // 0-4: Booked, Dispatched, In Transit, Arrived, Delivered
//         "timeline":[                   // newest first
//           {"title":"Present at Chennai Thousand Lights", "loc":"Chennai Thousand Lights",
//            "time":"Wed 02/12/2026 · 11:25 AM", "ico":"hub", "cls":"active", "live":true}, …]}}
//   404 {"status":"error","message":"LR number not found. …"}
//   400 {"status":"error","message":"The LR Number format is invalid."}
//
// The reply carries no sender or recipient details. Dates are DD/MM/YYYY in
// IST. It answers from Cloudflare's network, so no relay is needed.

const TRACK_URL = "https://akrexpress.com/wp-admin/admin-ajax.php";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Step {
  title?: string;
  loc?: string;
  time?: string;
}

interface AkrData {
  bookingStation?: string;
  destination?: string;
  deliveryDay?: string;
  status?: string;
  statusLabel?: string;
  timeline?: unknown[];
}

function mapStatus(text: string): ShipmentStatus {
  const t = text.toLowerCase();
  if (isAwaitingPickup(t)) return "pending";
  if (isFailedAttempt(t)) return "exception";
  const outcome = deliveryOutcome(t);
  if (outcome) return outcome;
  if (t.includes("out for delivery") || t.includes("out for del")) return "out_for_delivery";
  if (t.includes("rto") || t.includes("returned") || t.includes("return to")) return "returned";
  if (t.includes("undelivered") || t.includes("not delivered") || t.includes("hold") || t.includes("damage") || t.includes("unable")) {
    return "exception";
  }
  if (t.includes("booked") || t.includes("picked") || t.includes("pickup")) return "picked_up";
  if (
    t.includes("present at") ||
    t.includes("arrived") ||
    t.includes("reached") ||
    t.includes("received") ||
    t.includes("recieved") ||
    t.includes("dispatch") ||
    t.includes("despatch") ||
    t.includes("transit") ||
    t.includes("loaded") ||
    t.includes("departed") ||
    t.includes("forwarded")
  ) {
    return "in_transit";
  }
  return "unknown";
}

// Scans that mean the parcel has left (or is leaving) a station.
function isMovement(text: string): boolean {
  return /dispatch|despatch|transit|loaded|departed|forwarded/i.test(text);
}

// "Wed 02/12/2026 · 11:25 AM" (IST) → "02 Dec 2026 11:25 AM" plus an epoch.
function parseWhen(raw: string): { display: string; epoch: number } {
  const s = stripTags(raw);
  const m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})\D+(\d{1,2}):(\d{2})\s*([AP]M)?/i);
  if (!m) return { display: s, epoch: NaN };
  const [, d, mo, y, h, mi, ap] = m;
  let hh = Number(h);
  if (ap) hh = (hh % 12) + (ap.toUpperCase() === "PM" ? 12 : 0);
  const epoch = Date.UTC(+y, +mo - 1, +d, hh, +mi) - 5.5 * 60 * 60 * 1000;
  const time = ap ? `${h}:${mi} ${ap.toUpperCase()}` : `${h}:${mi}`;
  return { display: `${d.padStart(2, "0")} ${MONTHS[+mo - 1] ?? mo} ${y} ${time}`, epoch };
}

export function parseAkrTimeline(steps: Step[], bookingStation?: string): TrackingEvent[] {
  const parsed = steps
    .map((s) => {
      const description = stripTags(s.title ?? "");
      const when = parseWhen(s.time ?? "");
      return {
        epoch: when.epoch,
        event: {
          timestamp: when.display,
          status: mapStatus(description),
          location: stripTags(s.loc ?? "") || undefined,
          description,
        } as TrackingEvent,
      };
    })
    .filter((s) => s.event.description.length > 0);

  // Newest-first; callers want oldest-first. Booking and the first "Present
  // at" scan share a timestamp, so reverse first and sort stably.
  parsed.reverse();
  if (parsed.every((s) => Number.isFinite(s.epoch))) parsed.sort((a, b) => a.epoch - b.epoch);

  // "Present at <booking station>" before anything has moved is the parcel
  // sitting where it was booked, not in transit.
  const origin = bookingStation ? stripTags(bookingStation).toLowerCase() : "";
  let moved = false;
  for (const { event } of parsed) {
    if (isMovement(event.description)) moved = true;
    if (!moved && origin && event.status === "in_transit" && event.location?.toLowerCase() === origin) {
      event.status = "picked_up";
    }
  }
  return carryForwardStatus(parsed.map((s) => s.event));
}

export const akr: Carrier = {
  id: "akr",
  name: "AKR Express",
  async track(trackingNumber: string): Promise<TrackingResult> {
    if (!validTrackingNumber("akr", trackingNumber)) {
      throw new CarrierError("Invalid AKR Express LR number. It is one letter and 6-7 digits, e.g. A3983104.", "invalid_input", 400);
    }
    const lr = normaliseTrackingNumber("akr", trackingNumber);

    const res = await carrierFetch("AKR Express", TRACK_URL, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
        Origin: "https://akrexpress.com",
        Referer: "https://akrexpress.com/track/",
      },
      body: new URLSearchParams({ action: "akr_lr_track", lr_number: lr }).toString(),
      cache: "no-store",
    });

    if (res.status === 429) throw new CarrierError("AKR Express rate-limited", "rate_limited", 429);
    if (res.status === 404) throw new CarrierError("Tracking number not found", "not_found", 404);
    if (res.status === 400) throw new CarrierError("AKR Express rejected the LR number.", "invalid_input", 400);
    if (!res.ok) throw new CarrierError(`AKR Express upstream error (${res.status})`, "upstream_error", 502);

    const body = (await res.json().catch(() => null)) as { status?: string; data?: unknown } | null;
    if (!body || typeof body.status !== "string") {
      throw new CarrierError("Unexpected AKR Express response.", "upstream_error", 502);
    }
    if (body.status !== "success") throw new CarrierError("Tracking number not found", "not_found", 404);
    if (!body.data || typeof body.data !== "object" || Array.isArray(body.data)) {
      throw new CarrierError("Unexpected AKR Express response.", "upstream_error", 502);
    }
    const data = body.data as AkrData;
    const steps: unknown[] = Array.isArray(data.timeline) ? data.timeline : [];
    if (
      !hasStringFields(data, ["bookingStation", "destination", "deliveryDay", "status", "statusLabel"]) ||
      !steps.every((s) => hasStringFields(s, ["title", "loc", "time"]))
    ) {
      throw new CarrierError("Unexpected AKR Express response.", "upstream_error", 502);
    }

    const events = parseAkrTimeline(steps as Step[], data.bookingStation);
    // AKR's own summary: "delivered" is authoritative; otherwise read the label.
    const label = stripTags(data.statusLabel ?? "");
    const summary: ShipmentStatus | undefined =
      data.status === "delivered" ? "delivered" : label ? mapStatus(label) : undefined;
    if (events.length === 0 && !summary) throw new CarrierError("Tracking number not found", "not_found", 404);

    return {
      carrier: "akr",
      trackingNumber: lr,
      status: data.status === "delivered" ? "delivered" : overallStatus(events, summary),
      origin: stripTags(data.bookingStation ?? "") || undefined,
      destination: stripTags(data.destination ?? "") || undefined,
      events,
      fetchedAt: new Date().toISOString(),
      raw: { source: "api", url: TRACK_URL, status: data.status ?? null, statusLabel: label || null },
    };
  },
};
