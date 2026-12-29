import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { getCarrier } from "@/carriers/registry";
import { CarrierError, trackOptionsFromEnv, type TrackingResult } from "@/carriers/types";
import { getEnvAsync } from "@/lib/env";
import { clientIpFromHeaders } from "@/lib/rate-limit";
import { allowPublicLookup, LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";
import { displayStatus } from "@/lib/status";
import { count, lookupFailure } from "@/lib/counts";
import { Timeline } from "@/app/components/Timeline";
import { ResultMeta } from "@/app/components/ResultMeta";
import { ShareButton } from "@/app/components/ShareButton";
import { CopyButton } from "@/app/components/CopyButton";
import { WatchRequestForm } from "@/app/components/WatchRequestForm";
import { cardStyle, statusPillStyle, buttonStyle } from "@/app/styles";

export const dynamic = "force-dynamic";

interface Params {
  carrier: string;
  tracking: string;
}

// One carrier lookup per request, shared between generateMetadata and the page
// body. React's cache() is request-scoped in the App Router, so the share
// preview can carry the live status without hitting the carrier twice.
const lookup = cache(
  async (carrierId: string, tracking: string): Promise<{ result: TrackingResult | null; error: string | null }> => {
    const carrier = getCarrier(carrierId);
    if (!carrier) return { result: null, error: "unknown_carrier" };
    const env = await getEnvAsync();
    // Same per-visitor cap as the track API for carriers whose lookups are
    // costly; cache() above means the metadata and the page spend it once.
    if (!(await allowPublicLookup(env?.DB, carrierId, tracking, clientIpFromHeaders(await headers())))) {
      return { result: null, error: "rate_limited" };
    }
    try {
      const result = await carrier.track(tracking, trackOptionsFromEnv(env));
      await count(env?.DB, "lookup_ok", carrier.id);
      return { result, error: null };
    } catch (err) {
      const error = err instanceof CarrierError ? err.code : "error";
      const failure = lookupFailure(error);
      if (failure) await count(env?.DB, failure, carrier.id);
      return { result: null, error };
    }
  },
);

const OG_IMAGE = {
  url: "/opengraph-image.png",
  width: 1200,
  height: 630,
  alt: "ShipTrack — free courier tracking for India with email alerts",
};

export async function generateMetadata({ params }: { params: Promise<Params> }): Promise<Metadata> {
  const { carrier: carrierId, tracking } = await params;
  const carrierName = getCarrier(carrierId)?.name ?? carrierId;
  const { result } = await lookup(carrierId, tracking);
  const path = `/track/${carrierId}/${tracking}`;

  const status = result ? displayStatus(result.status, result.events[result.events.length - 1]?.description) : null;
  const title = status ? `${tracking} · ${status}` : `Track ${tracking} (${carrierName})`;

  let description = `Live tracking status and scan history for ${carrierName} shipment ${tracking}.`;
  if (result) {
    const latest = result.events[result.events.length - 1];
    const parts = [`${carrierName} · ${status}`];
    if (latest) {
      parts.push(
        [latest.description, latest.location, latest.timestamp].filter(Boolean).join(" · "),
      );
    }
    if (result.estimatedDelivery) parts.push(`Expected delivery ${result.estimatedDelivery}`);
    description = parts.join(". ") + ".";
  }

  return {
    title,
    description,
    alternates: { canonical: path },
    robots: { index: false, follow: true },
    // Setting openGraph here replaces the root object wholesale, so the
    // file-convention image has to be re-attached explicitly.
    openGraph: { type: "website", url: path, siteName: "ShipTrack", title, description, images: [OG_IMAGE] },
    twitter: { card: "summary_large_image", title, description, images: [OG_IMAGE.url] },
  };
}

export default async function PublicTrackPage({ params }: { params: Promise<Params> }) {
  const { carrier: carrierId, tracking } = await params;
  const carrier = getCarrier(carrierId);

  if (!carrier) {
    return (
      <Shell>
        <div style={{ ...cardStyle, textAlign: "center", padding: "40px 24px" }}>
          <div style={{ fontSize: 28, marginBottom: 8 }}>🤔</div>
          <div style={{ fontWeight: 600 }}>Unknown carrier &ldquo;{carrierId}&rdquo;</div>
          <p style={{ color: "var(--muted)", fontSize: 14 }}>
            <Link href="/">Go to ShipTrack</Link> to track a different shipment.
          </p>
        </div>
      </Shell>
    );
  }

  const { result, error } = await lookup(carrierId, tracking);
  const errorMsg: string | null = !error
    ? null
    : error === "not_found"
      ? "No tracking information found for this shipment."
      : error === "rate_limited"
        ? LOOKUP_LIMITED_MESSAGE
        : error === "invalid_input"
          ? // A mistyped or truncated link: retrying can never help, so don't suggest it.
            `That doesn't look like a ${carrier.name} tracking number. Check the number and try again.`
          : "Couldn't load tracking right now. Try again shortly.";

  return (
    <Shell>
      {errorMsg && (
        <div style={{ ...cardStyle, borderColor: "var(--danger-border)", background: "var(--danger-bg)", color: "var(--danger)", display: "flex", gap: 10, alignItems: "flex-start" }}>
          <span aria-hidden style={{ fontSize: 16, lineHeight: 1.4 }}>⚠</span>
          <div>
            <div style={{ fontSize: 14, fontWeight: 500 }}>{errorMsg}</div>
            {error === "not_found" && (
              <div style={{ fontSize: 13, marginTop: 4, color: "var(--fg-soft, var(--muted))" }}>
                Freshly booked shipments can take a few hours to show up at {carrier.name}. Please check back
                later.
              </div>
            )}
          </div>
        </div>
      )}

      {/* A number the carrier doesn't know is usually one it hasn't ingested
          yet, so offer to watch it rather than leaving the visitor at a dead
          end. No account needed — the API confirms the address by email. */}
      {error === "not_found" && (
        <div style={{ ...cardStyle, marginTop: 16 }}>
          <WatchRequestForm carrier={carrierId} carrierName={carrier.name} trackingNumber={tracking} />
        </div>
      )}

      {result && (
        <div style={{ ...cardStyle, padding: 0, overflow: "hidden", boxShadow: "var(--shadow-md)" }}>
          <div style={{ padding: "20px 24px", borderBottom: "1px solid var(--border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <div>
                <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500, marginBottom: 4 }}>
                  {carrier.name.toUpperCase()} · WAYBILL
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <span style={{ fontFamily: "ui-monospace, monospace", fontSize: 18, fontWeight: 600 }}>
                    {result.trackingNumber}
                  </span>
                  <CopyButton value={result.trackingNumber} />
                </div>
              </div>
              <span style={statusPillStyle(result.status)}>{displayStatus(result.status, result.events[result.events.length - 1]?.description)}</span>
            </div>
            {result.origin && result.destination && (
              <div style={{ marginTop: 14, display: "flex", alignItems: "center", gap: 12, fontSize: 14, color: "var(--fg-soft)" }}>
                <span style={{ fontWeight: 500 }}>{result.origin}</span>
                <span style={{ flex: 1, height: 1, background: "linear-gradient(90deg, var(--border-strong), var(--accent), var(--border-strong))" }} />
                <span style={{ fontWeight: 500 }}>{result.destination}</span>
              </div>
            )}
            <ResultMeta events={result.events} estimatedDelivery={result.estimatedDelivery} />
            <div style={{ marginTop: 16 }}>
              <ShareButton
                title={`Track ${result.trackingNumber}`}
                text={`Tracking ${carrier.name} shipment ${result.trackingNumber} — ${displayStatus(result.status, result.events[result.events.length - 1]?.description)}`}
              />
            </div>
          </div>
          <div style={{ padding: "8px 24px 20px" }}>
            <Timeline events={result.events} />
          </div>
        </div>
      )}

      {/* Found and still moving: offer alerts here too, not just on the home
          page. Same form as the not-found case (email confirm or WhatsApp
          code for guests; signed-in users' own address activates directly).
          Nothing to watch once it's delivered or returned. */}
      {result && result.status !== "delivered" && result.status !== "returned" && (
        <div style={{ ...cardStyle, marginTop: 16 }}>
          <WatchRequestForm carrier={carrierId} carrierName={carrier.name} trackingNumber={tracking} mode="changes" />
        </div>
      )}

      <div style={{ marginTop: 24, textAlign: "center" }}>
        <Link href="/" style={{ ...buttonStyle, textDecoration: "none", display: "inline-block" }}>
          Track another shipment
        </Link>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main style={{ maxWidth: 640, margin: "0 auto", padding: "48px 24px" }}>
      <h1 style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em", marginBottom: 4 }}>
        Shipment tracking
      </h1>
      <p style={{ color: "var(--muted-on-bg)", fontSize: 14, margin: "0 0 24px" }}>
        Shared via <Link href="/">ShipTrack</Link>
      </p>
      {children}
    </main>
  );
}
