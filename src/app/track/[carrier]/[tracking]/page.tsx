import type { Metadata } from "next";
import { cache } from "react";
import Link from "next/link";
import { headers } from "next/headers";
import { getCarrier } from "@/carriers/registry";
import { CarrierError, trackOptionsFromEnv, type TrackingResult } from "@/carriers/types";
import { getEnvAsync } from "@/lib/env";
import { clientIpFromHeaders } from "@/lib/rate-limit";
import { allowPublicLookup, LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";
import { headline, toneOf } from "@/lib/journey";
import { formatEta, formatEventTime } from "@/lib/dates";
import { readLook } from "@/lib/look";
import { ClassicTrack } from "@/app/classic/ClassicTrack";
import { count, lookupFailure } from "@/lib/counts";
import { noteCourier } from "@/lib/courier-health";
import { ParcelAnswer } from "@/app/components/ParcelAnswer";
import { ParcelDetails } from "@/app/components/ParcelDetails";
import { KeepChatClear } from "@/app/components/KeepChatClear";
import { WatchRequestForm } from "@/app/components/WatchRequestForm";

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
      await noteCourier(env?.DB, "lookup_ok", carrier.id);
      return { result, error: null };
    } catch (err) {
      const error = err instanceof CarrierError ? err.code : "error";
      const failure = lookupFailure(error);
      if (failure) await count(env?.DB, failure, carrier.id);
      await noteCourier(env?.DB, failure, carrier.id);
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

  const status = result ? headline(result) : null;
  const title = status ? `${tracking} · ${status}` : `Track ${tracking} (${carrierName})`;

  let description = `Live tracking status and scan history for ${carrierName} shipment ${tracking}.`;
  if (result) {
    const latest = result.events[result.events.length - 1];
    const parts = [`${carrierName} · ${status}`];
    if (latest) {
      parts.push(
        // The time as a person reads it ("13 Dec 2026, 2:45 pm IST"): couriers
        // that send ISO strings put "2026-12-13T09:15:00Z" in the share preview.
        [latest.description, latest.location, formatEventTime(latest.timestamp)].filter(Boolean).join(" · "),
      );
    }
    const eta = formatEta(result.estimatedDelivery);
    if (eta) parts.push(`Expected delivery ${eta}`);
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

  if ((await readLook()) === "classic") {
    const { result, error } = await lookup(carrierId, tracking);
    return <ClassicTrack carrier={carrier} carrierId={carrierId} tracking={tracking} result={result} error={error} />;
  }

  if (!carrier) {
    return (
      <Message title="We don’t know that courier">
        This link asks for “{carrierId}”. <Link href="/">Look the number up</Link> instead and we’ll work out who has it.
      </Message>
    );
  }

  const { result, error } = await lookup(carrierId, tracking);

  if (!result) {
    const [title, msg] =
      error === "not_found"
        ? ["Nothing found yet", `${carrier.name} doesn’t know ${tracking}. A parcel booked today can take from a few hours to a day to show up.`]
        : error === "rate_limited"
          ? ["Too many lookups", LOOKUP_LIMITED_MESSAGE]
          : error === "invalid_input"
            ? // A mistyped or truncated link: retrying can never help, so don't suggest it.
              ["That number doesn’t fit", `${tracking} isn’t shaped like a ${carrier.name} number. Check that the link is complete.`]
            : [`Couldn’t reach ${carrier.name}`, "Their site isn’t answering properly. Open this page again shortly."];
    return (
      <Message title={title} waiting={error === "not_found"} text={msg}>
        <Link href="/">Look up another parcel</Link>
        {/* A number the courier doesn't know is usually one it hasn't scanned
            yet, so offer to watch it rather than leaving a dead end. */}
        {error === "not_found" && (
          <div style={{ marginTop: 32 }}>
            <KeepChatClear>
              <WatchRequestForm carrier={carrierId} carrierName={carrier.name} trackingNumber={tracking} />
            </KeepChatClear>
          </div>
        )}
      </Message>
    );
  }

  return (
    <main>
      <section className="band" data-tone={toneOf(result.status)}>
        <ParcelAnswer result={result} />
      </section>
      <ParcelDetails
        result={result}
        carrierName={carrier.name}
        // Nothing to watch once it's delivered or returned. Guests confirm by
        // email or WhatsApp code; a signed-in visitor's own address starts at once.
        alerts={
          result.status !== "delivered" && result.status !== "returned" ? (
            <WatchRequestForm carrier={carrierId} carrierName={carrier.name} trackingNumber={tracking} mode="changes" />
          ) : undefined
        }
      />
      <p className="wrap" style={{ margin: "0 auto 24px" }}>
        <Link href="/">Look up another parcel</Link>
      </p>
    </main>
  );
}

function Message({ title, text, waiting, children }: { title: string; text?: string; waiting?: boolean; children: React.ReactNode }) {
  return (
    <main>
      <section className="band" data-tone={waiting ? "waiting" : undefined}>
        <div className="wrap answer">
          <h1>{title}</h1>
          {text && <p>{text}</p>}
        </div>
      </section>
      <div className="wrap under single">
        <div>{children}</div>
      </div>
    </main>
  );
}
