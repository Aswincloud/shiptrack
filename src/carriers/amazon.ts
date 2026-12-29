import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, carrierFetch } from "./types";
import { carryForwardStatus, overallStatus, isAwaitingPickup } from "./normalize";
import { validTrackingNumber } from "./validate";

// Amazon Shipping (India) — track.amazon.in. No credentials. The public tracker
// SPA loads `GET /api/tracker/<id>` (the same call this carrier makes). Nested
// fields (`progressTracker`, `eventHistory`) arrive as JSON *strings*.
//
// CSRF: the SPA copies <meta name="CSRF-TOKEN"> into `anti-csrftoken-a2z`. As of
// Sep 2026 the GET works without that header; we still send a browser UA.
//
// Not-found is HTTP 200 with:
//   progressTracker.errors[].errorCode === "TRACKING_ID_NOT_FOUND"
//
// IDs on this site are numeric (typically 12 digits). This is Amazon Shipping
// as a courier (AMZL / SWA), not an Amazon.in order ID.

const TRACK_URL = "https://track.amazon.in/api/tracker";
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const EVENT_DESCRIPTIONS: Record<string, string> = {
  CreationConfirmed: "Shipping label created",
  PickupDone: "Picked up",
  Received: "Arrived at facility",
  Departed: "Departed facility",
  OutForDelivery: "Out for delivery",
  Delivered: "Delivered",
  DeliveryAttempted: "Delivery attempted",
  Rejected: "Delivery rejected",
  Undeliverable: "Undeliverable",
  Returned: "Returned",
  ReturnInitiated: "Return initiated",
  HoldForPickup: "Held for pickup",
};

function parseNested<T>(value: unknown): T | null {
  if (value == null) return null;
  if (typeof value === "object") return value as T;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return null;
    }
  }
  return null;
}

function mapTrackingStatus(code: string | undefined): ShipmentStatus | undefined {
  const t = (code ?? "").toUpperCase();
  if (!t) return undefined;
  if (t === "DELIVERED") return "delivered";
  if (t === "OUT_FOR_DELIVERY" || t === "OFD") return "out_for_delivery";
  if (t === "RETURNED" || t === "RETURNING" || t === "RTO") return "returned";
  if (t === "EXCEPTION" || t === "UNDELIVERABLE" || t === "HOLD_FOR_PICKUP") return "exception";
  if (t === "PICKED_UP" || t === "PICKUP_DONE") return "picked_up";
  if (t === "IN_TRANSIT" || t === "INTRANSIT") return "in_transit";
  if (t === "PENDING" || t === "CREATED" || t === "LABEL_CREATED") return "pending";
  return undefined;
}

function mapEventCode(code: string | undefined): ShipmentStatus {
  const t = (code ?? "").toLowerCase();
  if (isAwaitingPickup(t)) return "pending";
  if (!t) return "unknown";
  if (t.includes("return")) return "returned";
  if (
    t.includes("undeliver") ||
    t.includes("reject") ||
    t.includes("attempt") ||
    t.includes("hold") ||
    t.includes("lost") ||
    t.includes("damage")
  ) {
    return "exception";
  }
  // Must precede the "deliver" test: "OutForDelivery" contains "deliver", so
  // checking delivered first reports an out-for-delivery parcel as delivered —
  // a terminal status, which would complete the watch and email "delivered".
  if (t.includes("outfordelivery") || t === "ofd" || t.includes("out_for_delivery")) return "out_for_delivery";
  // "delivered", not "deliver": a code this list doesn't know that merely
  // mentions delivery (a rescheduled or delayed delivery, a change to the
  // delivery address) is not a parcel in someone's hands, and "delivered" is
  // terminal. Such a code now falls through to "unknown", which keeps the
  // state the parcel was already in.
  if (t.includes("delivered")) return "delivered";
  if (t.includes("pickup") || t === "pickupdone") return "picked_up";
  if (
    t.includes("received") ||
    t.includes("departed") ||
    t.includes("transit") ||
    t.includes("arrived") ||
    t.includes("facility")
  ) {
    return "in_transit";
  }
  if (t.includes("creation") || t.includes("label") || t.includes("pending")) return "pending";
  return "unknown";
}

function titleFromCode(code: string): string {
  if (EVENT_DESCRIPTIONS[code]) return EVENT_DESCRIPTIONS[code];
  const spaced = code.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/_/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// Amazon's times ("Dec 2, 2026, 6:03:32 AM") carry no zone but are UTC: the
// tracker SPA converts them to the viewer's zone, and the promised delivery
// "Dec 9, 2026, 6:29:00 PM" is 11:59 PM IST, the end of the promised day.
// Every other carrier stamps IST, which is what dates.ts assumes for a
// zone-less string, so convert these to explicit ISO UTC here. Anything that
// isn't this shape (already ISO, or new) passes through untouched.
const AMAZON_TIME = /^([A-Za-z]{3,4})\s+(\d{1,2}),\s*(\d{4}),\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)$/i;
const MON = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MON_TITLE = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function amazonTimeToIso(raw: string | undefined): string | undefined {
  if (!raw) return raw;
  const m = raw.trim().replace(/\s+/g, " ").match(AMAZON_TIME);
  if (!m) return raw;
  const mo = MON.indexOf(m[1].toLowerCase().slice(0, 3));
  if (mo < 0) return raw;
  let h = Number(m[4]) % 12;
  if (m[7].toUpperCase() === "PM") h += 12;
  const t = Date.UTC(Number(m[3]), mo, Number(m[2]), h, Number(m[5]), Number(m[6] ?? 0));
  return Number.isFinite(t) ? new Date(t).toISOString().replace(".000Z", "Z") : raw;
}

/**
 * The string Amazon originally sent for an ISO time made by amazonTimeToIso
 * ("2026-12-02T06:03:32Z" -> "Dec 2, 2026, 6:03:32 AM"). The poller uses it
 * once per watch: a watch whose last_event_hash was built from the old,
 * zone-less string must not see the conversion as a new scan and email its
 * owner. Remove once no active Amazon watch predates the conversion.
 */
export function amazonLegacyTime(iso: string): string | undefined {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/);
  if (!m) return undefined;
  const h24 = Number(m[4]);
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${MON_TITLE[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}, ${h12}:${m[5]}:${m[6]} ${h24 < 12 ? "AM" : "PM"}`;
}

function formatLocation(loc: { city?: string; stateProvince?: string; postalCode?: string } | undefined): string | undefined {
  if (!loc) return undefined;
  const parts = [loc.city, loc.stateProvince, loc.postalCode].filter((p) => p && p.trim());
  return parts.length ? parts.join(", ") : undefined;
}

interface AmazonEvent {
  eventCode?: string;
  eventTime?: string;
  location?: { city?: string; stateProvince?: string; countryCode?: string; postalCode?: string };
  statusSummary?: { localisedStringId?: string };
}

interface ProgressTracker {
  errors?: Array<{ errorCode?: string; errorMessage?: string }>;
  summary?: {
    status?: string | null;
    metadata?: {
      trackingStatus?: { stringValue?: string };
      expectedDeliveryDate?: { date?: string };
      promisedDeliveryDate?: { date?: string };
      shipperName?: { stringValue?: string };
    };
  };
  progressMeter?: {
    milestoneList?: Array<{
      isActive?: boolean;
      eventSummary?: { timeElement?: string; statusElement?: { translatorString?: { localisedStringId?: string } } };
    }>;
  };
}

interface EventHistoryEnvelope {
  eventHistory?: AmazonEvent[];
}

function parseEvents(history: AmazonEvent[] | undefined): TrackingEvent[] {
  if (!Array.isArray(history)) return [];
  const events: TrackingEvent[] = [];
  for (const ev of history) {
    // The feed is someone else's JSON: skip an entry that isn't an event
    // rather than failing the whole lookup on it.
    if (!ev || typeof ev !== "object") continue;
    const code = typeof ev.eventCode === "string" ? ev.eventCode : "";
    const description = titleFromCode(code);
    if (!description) continue;
    events.push({
      timestamp: amazonTimeToIso(ev.eventTime) ?? "",
      status: mapEventCode(code),
      location: formatLocation(ev.location),
      description,
      rawCode: code || ev.statusSummary?.localisedStringId || undefined,
    });
  }
  // Feed is oldest-first in samples; sort when every timestamp parses so the
  // poller's last-event hash still points at the newest scan.
  const times = events.map((e) => Date.parse(e.timestamp));
  if (times.every((t) => Number.isFinite(t))) {
    return carryForwardStatus(
      events
        .map((e, i) => ({ e, t: times[i] }))
        .sort((a, b) => a.t - b.t)
        .map(({ e }) => e),
    );
  }
  return carryForwardStatus(events);
}

export const amazon: Carrier = {
  id: "amazon",
  name: "Amazon Shipping",
  async track(trackingNumber: string): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim();
    if (!validTrackingNumber("amazon", cleaned)) {
      throw new CarrierError("Invalid Amazon Shipping tracking ID format.", "invalid_input", 400);
    }

    const url = `${TRACK_URL}/${encodeURIComponent(cleaned)}`;
    const res = await carrierFetch("Amazon Shipping", url, {
      method: "GET",
      headers: {
        "User-Agent": UA,
        Accept: "application/json",
        Referer: `https://track.amazon.in/tracking/${cleaned}`,
      },
      cache: "no-store",
    });

    if (res.status === 429) throw new CarrierError("Amazon Shipping rate-limited", "rate_limited", 429);
    if (!res.ok) throw new CarrierError(`Amazon Shipping upstream error (${res.status})`, "upstream_error", 502);

    const data = (await res.json().catch(() => null)) as {
      progressTracker?: unknown;
      eventHistory?: unknown;
      shipperDetails?: { shipperName?: string };
    } | null;

    if (!data) throw new CarrierError("Amazon Shipping returned an unreadable response.", "upstream_error", 502);

    const tracker = parseNested<ProgressTracker>(data.progressTracker);
    const errors = Array.isArray(tracker?.errors) ? tracker.errors.filter((e) => e && typeof e === "object") : [];
    if (errors.some((e) => (e.errorCode ?? "").toUpperCase() === "TRACKING_ID_NOT_FOUND")) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }

    const history = parseNested<EventHistoryEnvelope>(data.eventHistory);
    const events = parseEvents(history?.eventHistory);
    const latest = events[events.length - 1];
    const meta = tracker?.summary?.metadata;
    // Newest scan first, like the other carriers here: Amazon's summary can lag
    // its own event feed. `mapEventCode` returns "unknown" rather than undefined,
    // so each step has to be filtered explicitly — `??` alone would stop at the
    // first "unknown" and never reach the later fallbacks.
    const summaryStatus = mapEventCode(tracker?.summary?.status ?? undefined);
    const status: ShipmentStatus = overallStatus(events, mapTrackingStatus(meta?.trackingStatus?.stringValue), summaryStatus);

    if (!latest && status === "unknown") {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }

    const origin = events.find((e) => e.location)?.location;

    return {
      carrier: "amazon",
      trackingNumber: cleaned,
      status,
      estimatedDelivery: amazonTimeToIso(meta?.expectedDeliveryDate?.date || meta?.promisedDeliveryDate?.date || undefined),
      origin,
      events,
      fetchedAt: new Date().toISOString(),
      raw: {
        source: "track.amazon.in",
        summaryStatus: tracker?.summary?.status ?? null,
        trackingStatus: meta?.trackingStatus?.stringValue ?? null,
        shipper: data.shipperDetails?.shipperName ?? meta?.shipperName?.stringValue ?? null,
      },
    };
  },
};
