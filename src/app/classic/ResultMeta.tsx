// Part of the old look, kept for people who prefer it (see src/lib/look.ts).
// A frozen copy: fix bugs here only if they matter before the folder is deleted.
import type { TrackingEvent } from "@/carriers/types";
import { displayCarrierDate, formatEta } from "@/lib/dates";
import { TimeAgo } from "../components/TimeAgo";

// The lines under the waybill: the newest scan in the carrier's own words
// (the status pill is a short label for it), when it happened (normalised,
// with a live "x ago"), and the expected delivery date. Shared by the home
// result card and the public /track page.
export function ResultMeta({ events, estimatedDelivery }: { events: TrackingEvent[]; estimatedDelivery?: string }) {
  const latest = events[events.length - 1];
  const when = latest ? displayCarrierDate(latest.timestamp) : null;
  // ETAs are days, sometimes carrying a meaningless midnight / end-of-day time.
  const etaText = formatEta(estimatedDelivery);

  return (
    <>
      {latest?.description && (
        <div style={{ marginTop: 12, fontSize: 15, fontWeight: 600, color: "var(--fg)", lineHeight: 1.35 }}>
          {latest.description}
          {latest.location && (
            <span style={{ fontWeight: 400, color: "var(--muted)" }}> · {latest.location}</span>
          )}
        </div>
      )}
      {when && when.text && (
        <div style={{ marginTop: 10, fontSize: 13, color: "var(--muted)", display: "flex", gap: 6, flexWrap: "wrap" }}>
          <span>Latest scan:</span>
          <strong style={{ color: "var(--fg)", fontWeight: 500 }}>{when.text}</strong>
          {when.date && <TimeAgo date={when.date} prefix="· " style={{ color: "var(--accent)", fontWeight: 500 }} />}
        </div>
      )}
      {etaText && (
        <div style={{ marginTop: 6, fontSize: 13, color: "var(--muted)" }}>
          Expected delivery: <strong style={{ color: "var(--fg)" }}>{etaText}</strong>
        </div>
      )}
    </>
  );
}
