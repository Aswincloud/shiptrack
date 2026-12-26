import { Carrier, CarrierError, ShipmentStatus, TrackingEvent, TrackingResult, TrackOptions, carrierFetch, RELAY_CAPTCHA_TIMEOUT_MS } from "./types";
import { carryForwardStatus, overallStatus, stripTags, isFailedAttempt, isAwaitingPickup, deliveryOutcome } from "./normalize";
import { validTrackingNumber } from "./validate";

// DTDC (dtdc.com) publishes no free developer API, and its public tracking
// page sits behind a captcha: the page mints a captcha, exchanges it for a
// single-use token, and only then will /wp-json/custom/v1/tracking/pull-details
// hand out the signed payload that www.dtdc.com/trackshipment renders. A
// captcha token is single-use, so every lookup - including every poller
// tick - needs a fresh solve, which needs OCR plus an Indian network egress
// (DTDC is slow and intermittently unreachable from Cloudflare).
//
// Both of those live in track-relay (relay/track-relay.py in this repo): a
// small service on the operator's home server, shared with TPC, exposed
// through the existing cloudflared tunnel at tpc-relay.aswincloud.com. It
// serves only GET /dtdc/track?awb=<AWB>, requires the shared secret in
// X-Relay-Secret, solves the captcha there, and passes DTDC's
// server-rendered result page straight back. This carrier only parses it.
//
// The relay is configured with TRACK_RELAY_URL / TRACK_RELAY_SECRET, falling
// back to the older TPC_RELAY_URL / TPC_RELAY_SECRET names (production set
// those for TPC, and it is the same service). Without a relay configured the
// carrier cannot track: there is no direct-from-Cloudflare path, so it
// fails fast with not_configured instead of hammering the captcha gate.
//
// Result page: DTDC renders one hidden template block per end-state
// (in-transit, out-for-delivery, delayed, undelivered, delivered), all
// carrying the same timeline; the real one is marked
// <div class="state-container active" id="state-…">. Only that block is
// parsed. Inside it:
//   - Origin / Destination sit in .location-value spans
//   - "Estimated Delivery Date" is followed by either a date or the text
//     "Will be updated once the shipment enters the DTDC network."
//   - scans are .timeline-status / .timeline-date / .timeline-description
//     triples, newest first, with one batch duplicated verbatim behind a
//     "show more" toggle (de-duplicated below)
// An unknown AWB still returns HTTP 200 with "Shipment Details Not Found"
// and no active block, so not-found keys off that, never the status code.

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
  if (t.includes("picked") || t.includes("pickup") || t.includes("pick up") || t.includes("booked")) return "picked_up";
  if (
    t.includes("in transit") ||
    t.includes("transit") ||
    t.includes("forwarded") ||
    t.includes("processed") ||
    t.includes("received") ||
    t.includes("recieved") ||
    t.includes("dispatch") ||
    t.includes("bagged") ||
    t.includes("arrived") ||
    t.includes("departed") ||
    t.includes("reached") ||
    t.includes("loaded")
  ) {
    return "in_transit";
  }
  return "unknown";
}

// The active state block: from its opening div to the next state block (or
// the end of the page). Style/script bodies are dropped first - DTDC inlines
// per-state CSS inside the block, and its text would pollute stripTags().
function activeBlock(html: string): string | null {
  const clean = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1>/gi, " ");
  const start = clean.search(/<div class="state-container active"/i);
  if (start < 0) return null;
  const rest = clean.slice(start);
  const next = rest.slice(10).search(/<div class="state-container"/i);
  return next < 0 ? rest : rest.slice(0, next + 10);
}

function locationValue(block: string, label: string): string | undefined {
  const re = new RegExp(
    `<span class="location-label">\\s*${label}:\\s*</span>\\s*<span class="location-value">([\\s\\S]*?)</span>`,
    "i",
  );
  const m = block.match(re);
  const v = m ? stripTags(m[1]) : "";
  return v.length ? v : undefined;
}

function estimatedDelivery(block: string): string | undefined {
  const m = block.match(
    /Estimated Delivery Date<\/h4>\s*<p class="main-status-note">([\s\S]*?)<\/p>/i,
  );
  if (!m) return undefined;
  const v = stripTags(m[1]);
  // Before the shipment is picked up DTDC prints a placeholder sentence
  // instead of a date; don't surface it as an ETA.
  if (!v || /will be updated/i.test(v)) return undefined;
  return v;
}

function parseEvents(block: string): TrackingEvent[] {
  const re =
    /<span class="timeline-status(?:-middle)?">([\s\S]*?)<\/span>\s*<span class="timeline-date(?:-middle)?">([\s\S]*?)<\/span>[\s\S]*?<div class="timeline-description(?:-middle)?">([\s\S]*?)<\/div>/gi;
  const newestFirst: TrackingEvent[] = [];
  for (const m of block.matchAll(re)) {
    const statusText = stripTags(m[1]);
    const timestamp = stripTags(m[2]);
    const description = stripTags(m[3]) || statusText;
    if (!statusText || !timestamp) continue;
    newestFirst.push({
      timestamp,
      // DTDC's headline wording ("Pickup rescheduled", "In Transit",
      // "Out for Delivery") is the precise scan label; the longer
      // description is usually a plainer restatement, so prefer the
      // headline as the display text and fall back to the description.
      status: mapStatus(`${statusText} ${description}`),
      description: statusText,
    });
  }

  // The "show more" batch repeats scans verbatim; drop exact repeats.
  const seen = new Set<string>();
  const unique = newestFirst.filter((e) => {
    const key = `${e.timestamp}|${e.description}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  // Page order is newest-first; callers require oldest-first.
  unique.reverse();
  return carryForwardStatus(unique);
}

export const dtdc: Carrier = {
  id: "dtdc",
  name: "DTDC",
  async track(trackingNumber: string, opts?: TrackOptions): Promise<TrackingResult> {
    const cleaned = trackingNumber.trim().toUpperCase();
    if (!validTrackingNumber("dtdc", cleaned)) {
      throw new CarrierError("Invalid DTDC AWB number format.", "invalid_input", 400);
    }

    const relayUrl = opts?.relayUrl ?? opts?.tpcRelayUrl;
    const relaySecret = opts?.relaySecret ?? opts?.tpcRelaySecret;
    if (!relayUrl || !relaySecret) {
      throw new CarrierError("DTDC tracking relay is not configured.", "not_configured", 503);
    }

    const url = `${relayUrl.replace(/\/$/, "")}/dtdc/track?awb=${encodeURIComponent(cleaned)}`;
    const res = await carrierFetch("DTDC", url, {
      method: "GET",
      headers: { Accept: "text/html, */*", "X-Relay-Secret": relaySecret },
      cache: "no-store",
    }, RELAY_CAPTCHA_TIMEOUT_MS);

    if (res.status === 429) throw new CarrierError("DTDC rate-limited", "rate_limited", 429);
    if (res.status === 401) {
      // Our own misconfiguration, not DTDC's: the Worker secret and the
      // relay's /etc/track-relay.env have drifted apart.
      throw new CarrierError("Tracking relay rejected the shared secret.", "not_configured", 503);
    }
    if (res.status === 503) {
      throw new CarrierError("DTDC tracking relay is not configured.", "not_configured", 503);
    }
    if (!res.ok) {
      throw new CarrierError(`DTDC upstream error via relay (${res.status})`, "upstream_error", 502);
    }

    const html = await res.text();
    if (/Shipment Details Not Found/i.test(html)) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }
    const block = activeBlock(html);
    if (!block) {
      throw new CarrierError("Unexpected DTDC response.", "upstream_error", 502);
    }

    const events = parseEvents(block);
    if (events.length === 0) {
      throw new CarrierError("Tracking number not found", "not_found", 404);
    }
    return {
      carrier: "dtdc",
      trackingNumber: cleaned,
      status: overallStatus(events),
      estimatedDelivery: estimatedDelivery(block),
      origin: locationValue(block, "Origin"),
      destination: locationValue(block, "Destination"),
      events,
      fetchedAt: new Date().toISOString(),
      raw: { source: "track-relay", url },
    };
  },
};
