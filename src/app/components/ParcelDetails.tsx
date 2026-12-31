import type { ReactNode } from "react";
import type { TrackingResult } from "@/carriers/types";
import { formatEta } from "@/lib/dates";
import { headline, tidyPlace } from "@/lib/journey";
import { CopyButton } from "./CopyButton";
import { KeepChatClear } from "./KeepChatClear";
import { RouteMap } from "./RouteMap";
import { ShareButton } from "./ShareButton";
import { SupportLink } from "./SupportLink";
import { Timeline } from "./Timeline";

// Everything under the band once a parcel is found: how it got here, the alert
// form, and the plain facts.
export function ParcelDetails({
  result,
  carrierName,
  alerts,
  shareUrl,
}: {
  result: TrackingResult;
  carrierName: string;
  alerts?: ReactNode;
  shareUrl?: string;
}) {
  const from = tidyPlace(result.origin);
  const to = tidyPlace(result.destination);
  const eta = result.status === "delivered" || result.status === "returned" ? "" : formatEta(result.estimatedDelivery);
  return (
    <div className="wrap under">
      <section>
        <h2>The journey so far</h2>
        <RouteMap result={result} />
        <Timeline events={result.events} />
        <p style={{ color: "var(--muted)", fontSize: 15, margin: 0 }}>Times are Indian time.</p>
      </section>
      <aside>
        {alerts && <KeepChatClear className="first-on-phone">{alerts}</KeepChatClear>}
        <section>
          <h2>Details</h2>
          <dl className="facts">
            <dt>Courier</dt>
            <dd>{carrierName}</dd>
            <dt>Number</dt>
            <dd>
              {result.trackingNumber} <CopyButton value={result.trackingNumber} />
            </dd>
            {from && (
              <>
                <dt>From</dt>
                <dd>{from}</dd>
              </>
            )}
            {to && (
              <>
                <dt>To</dt>
                <dd>{to}</dd>
              </>
            )}
            {eta && (
              <>
                <dt>Expected by</dt>
                <dd>{eta}</dd>
              </>
            )}
          </dl>
          <div style={{ marginTop: 18 }}>
            <ShareButton url={shareUrl} title={`Track ${result.trackingNumber}`} text={`${carrierName} parcel ${result.trackingNumber}: ${headline(result)}`} />
          </div>
        </section>
        {/* Asked once, when the parcel has arrived and nothing else is wanted. */}
        {result.status === "delivered" && (
          <section>
            <p style={{ margin: "0 0 10px", color: "var(--muted)" }}>ShipTrack is free and has no ads. If it helped, you can chip in.</p>
            <SupportLink />
          </section>
        )}
      </aside>
    </div>
  );
}
