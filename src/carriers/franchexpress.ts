import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, carrierFetch } from "./types";
import { carryForwardStatus, overallStatus, stripTags, isFailedAttempt, hasStringFields, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber } from "./validate";

// Franch Express (franchexpress.com) publishes no developer API. Their tracking
// page (/courier-tracking/) is a WordPress page whose form posts JSON to a PHP
// proxy in front of their courier software, which we call the same way:
//
//   POST https://franchexpress.com/proxy.php
//   Content-Type: application/json
//   {"awb":"<AWB>","captcha":""}
//
// The form carries a hidden `captcha` field that the page never fills in, and
// the proxy accepts it empty. It answers from Cloudflare's network (unlike
// TPC), so no relay is needed.
//
// Response (served as text/html, body is JSON):
//
//   {"status":"success","data":{
//     "dl_status":"0", "dl_status_txt":"In Transit",
//     "orgin":"TNMAA-MPZ", "dest":"TNPDY",        // branch codes
//     "consignment":"MDox - 1 Nos",
//     "frm_addr":"…", "to_addr":"…",              // sender/recipient name + address
//     "bk_dtm":"30-11-2026 10:21 PM", "delv_dtm":"-", "pod_image":"",
//     "tracking":[                                  // newest first
//       {"trans_dtm":"2026-12-01 10:06:23", "trans_for":"Received at Hub",
//        "from":"Pondicherry hub, TN", "to":"", "staff_area":"",
//        "awb_colors":"warning", "awb_icons":"fa-sign-in"}, …]}}
//
// Unknown, malformed and empty AWBs all return HTTP 200 with
// {"status":"error","data":[]}.
//
// Privacy: `frm_addr`, `to_addr`, `staff_area` and `pod_image` identify the
// sender, recipient, or delivery staff. They are never copied into the result
// (including `raw`), since any visitor can look up any AWB.
//
// The scan vocabulary ("Processed & Forwarded to Hub", "<hub> -to- <hub>") is
// the same courier software ST Courier runs, so status mapping follows
// stcourier.ts. Times are IST.

const TRACK_URL = "https://franchexpress.com/proxy.php";
const UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

interface Scan {
  trans_dtm?: string;
  trans_for?: string;
  from?: string;
  to?: string;
}

interface FeedData {
  dl_status_txt?: string;
  tracking?: Scan[];
}

function mapStatus(text: string): ShipmentStatus {
  const t = text.toLowerCase();
  if (isAwaitingPickup(t)) return "pending";
  if (isFailedAttempt(t)) return "exception";
  const outcome = deliveryOutcome(t);
  if (outcome) return outcome;
  if (t.includes("out for delivery") || t.includes("out for del")) return "out_for_delivery";
  if (t.includes("rto") || t.includes("returned") || t.includes("return to")) return "returned";
  if (
    t.includes("undelivered") ||
    t.includes("not delivered") ||
    t.includes("refused") ||
    t.includes("damage") ||
    t.includes("hold") ||
    t.includes("address") ||
    t.includes("closed") ||
    t.includes("unable")
  ) {
    return "exception";
  }
  if (t.includes("booked") || t.includes("picked") || t.includes("pickup") || t.includes("pick up")) return "picked_up";
  if (
    t.includes("transit") ||
    t.includes("forwarded") ||
    t.includes("processed") ||
    t.includes("received") ||
    t.includes("recieved") ||
    t.includes("dispatch") ||
    t.includes("bagged") ||
    t.includes("arrived") ||
    t.includes("departed")
  ) {
    return "in_transit";
  }
  return "unknown";
}

// "2026-12-01 10:06:23" (IST) → display "01 Dec 2026 10:06:23" and an epoch
// for ordering. Built by hand so the runtime's timezone never shifts it.
function parseWhen(raw: string): { display: string; epoch: number } {
  const m = raw.trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return { display: raw.trim(), epoch: NaN };
  const [, y, mo, d, hh, mm, ss = "00"] = m;
  const epoch = Date.UTC(+y, +mo - 1, +d, +hh, +mm, +ss) - 5.5 * 60 * 60 * 1000;
  return { display: `${d} ${MONTHS[+mo - 1] ?? mo} ${y} ${hh}:${mm}:${ss}`, epoch };
}

// "Chennai  hub, TN" + " &nbsp; -to- &nbsp; Pondicherry hub, TN"
//   → "Chennai hub, TN → Pondicherry hub, TN"
function route(from: string | undefined, to: string | undefined): string | undefined {
  const a = stripTags(from ?? "");
  const b = stripTags(to ?? "").replace(/^-to-\s*/i, "").trim();
  if (a && b) return `${a} → ${b}`;
  return a || b || undefined;
}

export function parseFranchScans(scans: Scan[]): TrackingEvent[] {
  const parsed = scans
    .map((s) => {
      const description = stripTags(s.trans_for ?? "");
      const when = parseWhen(s.trans_dtm ?? "");
      return {
        epoch: when.epoch,
        event: {
          timestamp: when.display,
          status: mapStatus(description),
          location: route(s.from, s.to),
          description,
        } satisfies TrackingEvent,
      };
    })
    .filter((s) => s.event.description.length > 0);

  // Feed is newest-first; callers want oldest-first (events[last] = latest).
  parsed.reverse();
  if (parsed.every((s) => Number.isFinite(s.epoch))) parsed.sort((a, b) => a.epoch - b.epoch);
  return carryForwardStatus(parsed.map((s) => s.event));
}

export const franchexpress: Carrier = {
  id: "franchexpress",
  name: "Franch Express",
  async track(trackingNumber: string): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim();
    if (!validTrackingNumber("franchexpress", cleaned)) {
      throw new CarrierError("Invalid Franch Express AWB format.", "invalid_input", 400);
    }

    const res = await carrierFetch("Franch Express", TRACK_URL, {
      method: "POST",
      headers: {
        "User-Agent": UA,
        Accept: "application/json, text/javascript, */*; q=0.01",
        "Content-Type": "application/json",
        Origin: "https://franchexpress.com",
        Referer: "https://franchexpress.com/courier-tracking/",
      },
      body: JSON.stringify({ awb: cleaned, captcha: "" }),
      cache: "no-store",
    });

    if (res.status === 429) throw new CarrierError("Franch Express rate-limited", "rate_limited", 429);
    if (!res.ok) throw new CarrierError(`Franch Express upstream error (${res.status})`, "upstream_error", 502);

    // Served as text/html, so parse the text rather than trusting the header.
    const body = (await res.text().then(
      (t) => {
        try {
          return JSON.parse(t) as unknown;
        } catch {
          return null;
        }
      },
      () => null,
    )) as { status?: string; data?: FeedData | unknown[] } | null;

    if (!body || typeof body.status !== "string") {
      throw new CarrierError("Unexpected Franch Express response.", "upstream_error", 502);
    }
    if (body.status !== "success") {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }
    const data = (body.data && !Array.isArray(body.data) ? body.data : {}) as FeedData;
    const scans: unknown[] = Array.isArray(data.tracking) ? data.tracking : [];
    // A null or scalar entry means the shape changed; report it like any other
    // malformed reply rather than crashing into a generic 500.
    if (
      !hasStringFields(data, ["dl_status_txt"]) ||
      !scans.every((s) => hasStringFields(s, ["trans_dtm", "trans_for", "from", "to"]))
    ) {
      throw new CarrierError("Unexpected Franch Express response.", "upstream_error", 502);
    }
    const events = parseFranchScans(scans as Scan[]);
    const summary = stripTags(data.dl_status_txt ?? "") || undefined;
    if (events.length === 0 && !summary) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }

    // The booking scan names the origin branch in words ("MEPZ, TN"); the
    // summary's orgin/dest are internal branch codes ("TNMAA-MPZ"), so skip them.
    const booked = events.find((e) => e.status === "picked_up");
    return {
      carrier: "franchexpress",
      trackingNumber: cleaned,
      status: overallStatus(events, summary ? mapStatus(summary) : undefined),
      origin: booked?.location,
      events,
      fetchedAt: new Date().toISOString(),
      raw: { source: "api", url: TRACK_URL, statusText: summary ?? null },
    };
  },
};
