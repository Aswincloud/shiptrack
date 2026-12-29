// Part of the old look, kept for people who prefer it (see src/lib/look.ts).
// A frozen copy: fix bugs here only if they matter before the folder is deleted.
import Link from "next/link";
import type { Carrier, TrackingResult } from "@/carriers/types";
import { displayStatus } from "@/lib/status";
import { LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";
import { CopyButton } from "../components/CopyButton";
import { ShareButton } from "../components/ShareButton";
import { ResultMeta } from "./ResultMeta";
import { Timeline } from "./Timeline";
import { WatchRequestForm } from "./WatchRequestForm";
import { cardStyle, statusPillStyle, buttonStyle } from "./styles";

export function ClassicTrack({
  carrier,
  carrierId,
  tracking,
  result,
  error,
}: {
  carrier: Carrier | undefined;
  carrierId: string;
  tracking: string;
  result: TrackingResult | null;
  error: string | null;
}) {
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
