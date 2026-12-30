import {
  Carrier,
  CarrierError,
  ShipmentStatus,
  TrackingEvent,
  TrackingResult,
  TrackOptions,
  carrierFetch,
} from "./types";
import { carryForwardStatus, overallStatus, isFailedAttempt, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber } from "./validate";

// Delhivery is tracked from two sources, best-first.
//
// 1. The token-gated account API, when DELHIVERY_API_TOKEN is configured. It
//    returns a full, dated scan history but only for shipments booked under the
//    operator's own account.
//      https://track.delhivery.com/api/v1/packages/json/?token=<TOKEN>&waybill=<AWB>&verbose=2
//    Success envelope:
//      { ShipmentData: [ { Shipment: {
//          Status: { Status, StatusDateTime, StatusLocation, Instructions },
//          Scans: [ { ScanDetail: { Scan, ScanDateTime, ScannedLocation, Instructions, StatusCode } } ],
//          Origin, Destination, ExpectedDeliveryDate, ... } } ] }
//    Not-found envelope:
//      { Success: false, Error: "No such waybill or Order Id found" }
//
// 2. The endpoint Delhivery's own public tracking page calls, for everything
//    else. It needs no credentials — the only gate is an Origin header:
//      GET https://dlv-api.delhivery.com/v3/unified-tracking?wbn=<AWB>
//      Origin: https://www.delhivery.com
//    Without that header it answers 401 "ERROR: Invalid Origin". It accepts
//    11-14 digit numeric waybills; 10 digits or any letter gets a 400
//    "Please enter a valid waybill number (WBN)", and an unknown-but-well-formed
//    AWB comes back as 200 with `{"message":"invalid AWB or very old package",
//    "data":[]}`.
//
// The public feed is deliberately thinner than the account API: it carries the
// current status and the expected delivery date, but its per-scan `scanDate` /
// `scanDateTime` fields come back empty (verbose=2, scans=true, pt=true and
// expand=scans all return the same thing). Only top-level `status.statusDateTime`
// is reliably dated, which is why parsePublicEvents always ends on an event
// built from it — the poller's `timestamp|rawCode|description` change hash needs
// a timestamp that actually moves.
//
// So this carrier is no longer `privateOnly`: any AWB resolves, and the
// operator's own additionally get full scan history.

const TRACK_URL = "https://track.delhivery.com/api/v1/packages/json/";
const PUBLIC_URL = "https://dlv-api.delhivery.com/v3/unified-tracking";
const PUBLIC_ORIGIN = "https://www.delhivery.com";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

function mapStatus(statusType: string | undefined, status: string | undefined): ShipmentStatus {
  // Delhivery exposes a coarse "StatusType" (UD = undelivered/in-transit, DL =
  // delivered, RT = RTO/returned, PU = pickup) plus a free-text Status. Use
  // both, preferring the explicit code.
  // The public feed is someone else's JSON; a field that isn't text is no status.
  if (typeof statusType !== "string") statusType = undefined;
  if (typeof status !== "string") status = undefined;
  const code = (statusType ?? "").toUpperCase();
  // "DL" closes the shipment either way: Delhivery also reports a return that
  // reached the seller as DL, with Status "RTO". Only the text tells them apart.
  if (code === "DL") return /\brto\b|\breturn/i.test(status ?? "") ? "returned" : "delivered";
  if (code === "RT") return "returned";
  // "PU" covers the whole pickup stage, including "Pickup scheduled" /
  // "Out for pickup" before anything is collected; let the text decide those.
  const t = (status ?? "").toLowerCase();
  // The summary status for a manifested parcel nobody has collected (grouped
  // as "Pick up Pending"). Matched exactly here rather than in the shared
  // isAwaitingPickup(): generic "waiting for pickup" text elsewhere can mean
  // waiting for the consignee to collect at a branch.
  if (/^waiting[_ ]?(?:for[_ ]?)?pickup$/.test(t.trim())) return "pending";
  if (isAwaitingPickup(t)) return "pending";
  // "Manifested" is the seller creating the shipment; Delhivery's next state
  // is "Not Picked". It was read as picked_up, sending a false "picked up".
  // A failed or returning manifest isn't a fresh booking; leave those to the
  // failure/return rules below.
  if (t.includes("manifest") && !/fail|cancel|reject|rto|return/.test(t)) return "pending";
  if (code === "PU") return "picked_up";

  if (isFailedAttempt(t)) return "exception";
  if (t.includes("rto") || t.includes("returned") || t.includes("return to")) return "returned";
  const outcome = deliveryOutcome(t);
  if (outcome) return outcome;
  // Last-leg phrases only. A bare "dispatched" / "outscan" is a parcel leaving
  // a hub (see the Shiprocket note on Blue Dart's "outscanned to network") and
  // falls through to in_transit below.
  if (
    t.includes("out for delivery") ||
    t.includes("dispatched for delivery") ||
    t.includes("out scan for delivery") ||
    t.includes("outscan for delivery")
  )
    return "out_for_delivery";
  if (
    t.includes("undelivered") ||
    t.includes("not delivered") ||
    t.includes("unable") ||
    t.includes("failed") ||
    t.includes("exception") ||
    t.includes("hold") ||
    t.includes("address") ||
    t.includes("closed")
  )
    return "exception";
  if (t.includes("picked") || t.includes("pickup") || t.includes("pick up")) return "picked_up";
  if (
    t.includes("transit") ||
    t.includes("scan") ||
    t.includes("dispatched") ||
    t.includes("received") ||
    t.includes("recieved") ||
    t.includes("departed") ||
    t.includes("arrived") ||
    t.includes("bag")
  )
    return "in_transit";
  return "unknown";
}

// ---------------------------------------------------------------------------
// Source 1: token-gated account API
// ---------------------------------------------------------------------------

interface ScanDetail {
  Scan?: string;
  ScanDateTime?: string;
  ScannedLocation?: string;
  Instructions?: string;
  StatusCode?: string;
  StatusType?: string;
}

function parseScans(scans: Array<{ ScanDetail?: ScanDetail }> | undefined): TrackingEvent[] {
  if (!Array.isArray(scans)) return [];
  const events: TrackingEvent[] = [];
  for (const s of scans) {
    const d = s?.ScanDetail;
    if (!d) continue;
    const description = d.Instructions || d.Scan || "";
    if (!description) continue;
    events.push({
      timestamp: d.ScanDateTime ?? "",
      status: mapStatus(d.StatusType, d.Scan || d.Instructions),
      location: d.ScannedLocation || undefined,
      description,
      rawCode: d.StatusCode || undefined,
    });
  }
  // Delhivery returns scans oldest-first; keep that so events[last] is latest.
  return carryForwardStatus(events);
}

// Returns null when the AWB simply isn't under this account, so the caller can
// fall through to the public feed. Throws only on malformed responses.
async function trackViaToken(cleaned: string, token: string): Promise<TrackingResult | null> {
  const url = `${TRACK_URL}?waybill=${encodeURIComponent(cleaned)}&verbose=2`;
  const res = await carrierFetch("Delhivery", url, {
    method: "GET",
    headers: { "User-Agent": UA, Accept: "application/json", Authorization: `Token ${token}` },
    cache: "no-store",
  });

  if (res.status === 401 || res.status === 403) {
    // Bad or revoked token. Not fatal any more — the public feed still works.
    return null;
  }
  if (res.status === 429) throw new CarrierError("Delhivery rate-limited", "rate_limited", 429);
  if (!res.ok) throw new CarrierError(`Delhivery upstream error (${res.status})`, "upstream_error", 502);

  const data = (await res.json()) as {
    Success?: boolean;
    Error?: string;
    ShipmentData?: Array<{
      Shipment?: {
        Status?: { Status?: string; StatusType?: string; StatusDateTime?: string; StatusLocation?: string; Instructions?: string };
        Scans?: Array<{ ScanDetail?: ScanDetail }>;
        Origin?: string;
        Destination?: string;
        ExpectedDeliveryDate?: string;
      };
    }>;
  };

  const shipment = data.ShipmentData?.[0]?.Shipment;
  if (!shipment) return null;

  const events = parseScans(shipment.Scans);
  const topStatus = shipment.Status;
  // The account API's top-level Status is authoritative when it maps; otherwise
  // fall back to the newest known scan.
  const top = topStatus?.Status || topStatus?.StatusType ? mapStatus(topStatus.StatusType, topStatus.Status) : undefined;
  const status: ShipmentStatus = top && top !== "unknown" ? top : overallStatus(events, top);

  return {
    carrier: "delhivery",
    trackingNumber: cleaned,
    status,
    estimatedDelivery: shipment.ExpectedDeliveryDate || undefined,
    origin: shipment.Origin || undefined,
    destination: shipment.Destination || undefined,
    events,
    fetchedAt: new Date().toISOString(),
    raw: { source: "account-api", statusType: topStatus?.StatusType ?? null },
  };
}

// ---------------------------------------------------------------------------
// Source 2: credential-free endpoint behind Delhivery's public track page
// ---------------------------------------------------------------------------

interface PublicScan {
  scanDate?: string;
  scanDateTime?: string;
  scanNslRemark?: string;
  cityLocation?: string;
  scanType?: string;
  scan?: string;
  scannedLocation?: string;
}

interface PublicState {
  label?: string;
  date?: string;
  scanDateTime?: string;
  scans?: PublicScan[];
}

interface PublicShipment {
  awb?: string;
  status?: { status?: string; statusDateTime?: string; statusType?: string; instructions?: string };
  trackingStates?: PublicState[];
  destination?: string;
  deliveryDate?: string;
  promiseDeliveryDate?: string;
}

function parsePublicEvents(d: PublicShipment): TrackingEvent[] {
  const events: TrackingEvent[] = [];

  // trackingStates groups scans by state label, oldest state first. The scans
  // themselves usually carry no date on this feed; keep them anyway for the
  // location and remark, with an empty timestamp the UI renders as blank.
  // An entry that isn't a state or a scan is skipped: one bad row must not
  // cost the visitor the rest of the history.
  for (const state of Array.isArray(d.trackingStates) ? d.trackingStates : []) {
    if (!state || typeof state !== "object") continue;
    for (const sc of Array.isArray(state.scans) ? state.scans : []) {
      if (!sc || typeof sc !== "object") continue;
      const description = sc.scanNslRemark || sc.scan;
      if (!description) continue;
      events.push({
        timestamp: sc.scanDateTime || sc.scanDate || state.scanDateTime || state.date || "",
        status: mapStatus(sc.scanType, sc.scan),
        location: sc.scannedLocation || sc.cityLocation || undefined,
        description,
        rawCode: sc.scanType || undefined,
      });
    }
  }

  // `status` is the current state and the one field this feed reliably dates,
  // so it becomes the newest event — unless the last scan already says exactly
  // the same thing, in which case that scan is the same event without a date.
  const st = d.status;
  const description = st?.instructions || st?.status;
  if (typeof st?.statusDateTime === "string" && st.statusDateTime && typeof description === "string" && description) {
    const last = events[events.length - 1];
    if (last && last.description === description) {
      last.timestamp = st.statusDateTime;
    } else {
      // No location: the public feed gives none for the top-level status, and
      // borrowing the previous scan's would invent a position.
      events.push({
        timestamp: st.statusDateTime,
        status: mapStatus(st.statusType, st.status),
        description,
        rawCode: st.statusType || undefined,
      });
    }
  }

  return carryForwardStatus(events);
}

async function trackViaPublic(cleaned: string): Promise<TrackingResult> {
  const url = `${PUBLIC_URL}?wbn=${encodeURIComponent(cleaned)}`;
  const res = await carrierFetch("Delhivery", url, {
    method: "GET",
    headers: {
      "User-Agent": UA,
      Accept: "application/json",
      Origin: PUBLIC_ORIGIN,
      Referer: `${PUBLIC_ORIGIN}/tracking`,
    },
    cache: "no-store",
  });

  if (res.status === 429) throw new CarrierError("Delhivery rate-limited", "rate_limited", 429);
  // 400 is Delhivery's own format rejection; our regex is looser than theirs, so
  // read it as "no such shipment" rather than an upstream failure.
  if (!res.ok && res.status !== 400) {
    throw new CarrierError(`Delhivery upstream error (${res.status})`, "upstream_error", 502);
  }

  const body = (await res.json().catch(() => null)) as
    | { statusCode?: number; message?: string; data?: PublicShipment[] }
    | null;

  if (!body) throw new CarrierError("Delhivery returned an unreadable response.", "upstream_error", 502);
  if (res.status === 400 || body.statusCode === 400) {
    throw new CarrierError("Tracking number not found", "not_found", 404);
  }

  // Unknown or aged-out AWBs come back 200 with an empty data array.
  if (body.data !== undefined && body.data !== null && !Array.isArray(body.data)) {
    throw new CarrierError("Delhivery returned an unreadable response.", "upstream_error", 502);
  }
  const d = body.data?.[0];
  if (!d || typeof d !== "object") throw new CarrierError("Tracking number not found", "not_found", 404);

  const events = parsePublicEvents(d);
  return {
    carrier: "delhivery",
    trackingNumber: cleaned,
    status: overallStatus(events, mapStatus(d.status?.statusType, d.status?.status)),
    // deliveryDate is the human string their page shows ("12 Sep 2026, Evening");
    // promiseDeliveryDate is the ISO backstop.
    estimatedDelivery: d.deliveryDate || d.promiseDeliveryDate || undefined,
    // The public feed exposes no origin, only a destination.
    destination: d.destination || undefined,
    events,
    fetchedAt: new Date().toISOString(),
    raw: { source: "public", statusType: d.status?.statusType ?? null, message: body.message ?? null },
  };
}

export const delhivery: Carrier = {
  id: "delhivery",
  name: "Delhivery",
  async track(trackingNumber: string, opts?: TrackOptions): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim();
    if (!validTrackingNumber("delhivery", cleaned)) {
      throw new CarrierError("Invalid Delhivery waybill format.", "invalid_input", 400);
    }

    const token = opts?.delhiveryToken;
    if (token) {
      try {
        const viaToken = await trackViaToken(cleaned, token);
        if (viaToken) return viaToken;
      } catch {
        // Account API unavailable (rate limit, outage, bad token). The public
        // feed is a strictly better answer than failing the request.
      }
    }

    return trackViaPublic(cleaned);
  },
};
