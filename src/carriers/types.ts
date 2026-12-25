export type ShipmentStatus =
  | "pending"
  | "picked_up"
  | "in_transit"
  | "out_for_delivery"
  | "delivered"
  | "exception"
  | "returned"
  | "unknown";

export interface TrackingEvent {
  timestamp: string;
  status: ShipmentStatus;
  location?: string;
  description: string;
  rawCode?: string;
}

export interface TrackingResult {
  carrier: string;
  trackingNumber: string;
  status: ShipmentStatus;
  estimatedDelivery?: string;
  origin?: string;
  destination?: string;
  events: TrackingEvent[];
  fetchedAt: string;
  raw?: unknown;
}

// Per-request options passed to a carrier. Most carriers ignore this; carriers
// that need credentials (e.g. Delhivery's token-gated API) read them here so
// the carrier modules stay free of any environment/Cloudflare coupling.
export interface TrackOptions {
  delhiveryToken?: string;
  // The general tracking relay (relay/track-relay.py): a small service on an
  // Indian host that fetches carriers which don't answer Cloudflare. TPC
  // uses it for its India-only feed, DTDC for its captcha-gated tracking -
  // see tpc.ts / dtdc.ts. The tpcRelay* names are the pre-generalisation
  // spellings, kept so deployed secrets keep working.
  relayUrl?: string;
  relaySecret?: string;
  tpcRelayUrl?: string;
  tpcRelaySecret?: string;
}

// Build the per-request carrier options from an environment. Every caller of
// Carrier.track() (track page, track API, poller) goes through this, so a new
// carrier credential is added in one place.
export function trackOptionsFromEnv(env: {
  DELHIVERY_API_TOKEN?: string;
  TRACK_RELAY_URL?: string;
  TRACK_RELAY_SECRET?: string;
  TPC_RELAY_URL?: string;
  TPC_RELAY_SECRET?: string;
} | null | undefined): TrackOptions {
  return {
    delhiveryToken: env?.DELHIVERY_API_TOKEN,
    relayUrl: env?.TRACK_RELAY_URL ?? env?.TPC_RELAY_URL,
    relaySecret: env?.TRACK_RELAY_SECRET ?? env?.TPC_RELAY_SECRET,
    tpcRelayUrl: env?.TPC_RELAY_URL,
    tpcRelaySecret: env?.TPC_RELAY_SECRET,
  };
}

export interface Carrier {
  id: string;
  name: string;
  // Set when the carrier can only track shipments booked under the operator's
  // own account (not arbitrary public AWBs). Surfaced in the UI as a note.
  privateOnly?: boolean;
  track(trackingNumber: string, opts?: TrackOptions): Promise<TrackingResult>;
}

export class CarrierError extends Error {
  constructor(
    message: string,
    public readonly code: "not_configured" | "not_found" | "rate_limited" | "upstream_error" | "invalid_input",
    public readonly status: number = 500,
  ) {
    super(message);
    this.name = "CarrierError";
  }
}

// How long one request to a courier may take. fetch() has no timeout of its
// own, so a courier that accepted the connection and then went quiet held the
// visitor's request open, and a poller lane with it, for as long as it liked.
export const CARRIER_TIMEOUT_MS = 20_000;
// The tracking relay solves a captcha (several tries) before it can answer for
// DTDC and India Post, so those two calls get longer.
export const RELAY_CAPTCHA_TIMEOUT_MS = 90_000;

/**
 * fetch() for carriers: gives up after `timeoutMs`, and reports a courier that
 * can't be reached (timeout, DNS, reset connection) as an upstream_error like
 * any other courier failure, instead of an unexplained 500.
 */
export async function carrierFetch(
  carrierName: string,
  url: string,
  init: RequestInit = {},
  timeoutMs: number = CARRIER_TIMEOUT_MS,
): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new CarrierError(`${carrierName} did not answer in time`, "upstream_error", 504);
    }
    throw new CarrierError(`Could not reach ${carrierName}`, "upstream_error", 502);
  }
}
