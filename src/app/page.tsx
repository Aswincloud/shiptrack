"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import type { TrackingResult } from "@/carriers/types";
import { AUTO_CARRIER, detectRounds } from "@/carriers/detect";
import { CARRIER_IDS, carrierName, isCarrierId } from "@/carriers/names";
import { displayStatus } from "@/lib/status";
import { LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";
import { withParcel } from "@/lib/after-login";
import { inputStyle, buttonStyle, buttonGhostStyle, cardStyle, statusPillStyle } from "./styles";
import { Timeline } from "./components/Timeline";
import { ResultMeta } from "./components/ResultMeta";
import { ShareButton } from "./components/ShareButton";
import { CopyButton } from "./components/CopyButton";
import { ResultSkeleton } from "./components/ResultSkeleton";
import { IntervalPicker } from "./components/IntervalPicker";
import { WatchRequestForm } from "./components/WatchRequestForm";

const DEFAULT_INTERVAL_SECONDS = 15 * 60;

const labelForCarrier = carrierName;
function isKnownCarrier(id: string): boolean {
  return id === AUTO_CARRIER || isCarrierId(id);
}
function listLabels(ids: string[]): string {
  const names = ids.map(labelForCarrier);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

type ApiFailure = { error?: string; message?: string };
type LookupOutcome =
  | { ok: true; carrier: string; result: TrackingResult }
  | { ok: false; carrier: string; status: number; body: ApiFailure };

async function lookupOne(carrierId: string, tracking: string): Promise<LookupOutcome> {
  const res = await fetch(`/api/track/${encodeURIComponent(carrierId)}/${encodeURIComponent(tracking)}`);
  const body = await res.json().catch(() => ({}));
  return res.ok
    ? { ok: true, carrier: carrierId, result: body as TrackingResult }
    : { ok: false, carrier: carrierId, status: res.status, body: body as ApiFailure };
}

// Resolve as soon as any candidate succeeds; otherwise collect every failure.
function firstSuccess(lookups: Promise<LookupOutcome>[]): Promise<{ hit: LookupOutcome | null; failures: LookupOutcome[] }> {
  return new Promise((resolve) => {
    const failures: LookupOutcome[] = [];
    let pending = lookups.length;
    for (const p of lookups) {
      p.then(
        (o) => {
          if (o.ok) return resolve({ hit: o, failures });
          failures.push(o);
          if (--pending === 0) resolve({ hit: null, failures });
        },
        () => {
          failures.push({ ok: false, carrier: "", status: 0, body: { error: "network" } });
          if (--pending === 0) resolve({ hit: null, failures });
        },
      );
    }
  });
}

// Turn API error codes into copy a person can act on. Carrier-specific
// invalid_input messages are already good, so those pass through.
function describeFailure(f: LookupOutcome & { ok: false }, carrierId: string): { msg: string; retry: boolean } {
  const name = labelForCarrier(carrierId);
  switch (f.body.error) {
    case "not_found":
      return { msg: `No shipment found with that number at ${name}.`, retry: false };
    case "invalid_input":
      return { msg: f.body.message ?? `That doesn't look like a valid ${name} tracking number.`, retry: false };
    case "rate_limited":
      // Our own per-visitor cap (DTDC, India Post) is not the carrier's doing
      // and doesn't clear in a minute, so say what the API said.
      if (f.body.message === LOOKUP_LIMITED_MESSAGE) return { msg: LOOKUP_LIMITED_MESSAGE, retry: false };
      return { msg: `${name} is rate-limiting lookups right now. Try again in a minute.`, retry: true };
    case "upstream_error":
      return { msg: `Couldn't reach ${name} just now. Try again shortly.`, retry: true };
    case "network":
      return { msg: "Network error. Check your connection and try again.", retry: true };
    default:
      return { msg: f.body.message ?? f.body.error ?? "Something went wrong. Try again.", retry: true };
  }
}

type UiError = { msg: string; retry: boolean };

export default function Home() {
  const [carrier, setCarrier] = useState<string>(AUTO_CARRIER);
  const [tracking, setTracking] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TrackingResult | null>(null);
  // Carrier the shown result actually came from (differs from `carrier` in auto mode).
  const [resolvedCarrier, setResolvedCarrier] = useState<string | null>(null);
  const [error, setError] = useState<UiError | null>(null);
  // When a track comes back not_found, remember the (carrier, tracking) the
  // user typed so we can offer to pre-watch it before the carrier ingests it.
  const [notFound, setNotFound] = useState<{ carrier: string; tracking: string } | null>(null);

  // The lookup itself failed (courier down, our own per-visitor cap), so there
  // is nothing to show, but alerts can still be set up: the poller looks the
  // parcel up on its own schedule. Matters most for someone sent back here
  // after signing in to do exactly that.
  const [unloaded, setUnloaded] = useState<{ carrier: string; tracking: string } | null>(null);

  const runLookup = useCallback(async (carrierSel: string, raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    setLoading(true);
    setError(null);
    setResult(null);
    setResolvedCarrier(null);
    setNotFound(null);
    setUnloaded(null);

    // Carriers asked together, then any worth asking only if those all miss.
    const rounds = carrierSel === AUTO_CARRIER ? detectRounds(cleaned) : [[carrierSel]];
    const targets = rounds.flat();
    if (targets.length === 0) {
      setError({
        msg: "That doesn't look like a tracking number we recognise. Pick the carrier from the list and try again.",
        retry: false,
      });
      setLoading(false);
      return;
    }

    try {
      let hit: LookupOutcome | null = null;
      const failures: LookupOutcome[] = [];
      for (const round of rounds) {
        const r = await firstSuccess(round.map((id) => lookupOne(id, cleaned)));
        hit = r.hit;
        failures.push(...r.failures);
        if (hit) break;
      }
      if (hit && hit.ok) {
        setResult(hit.result);
        setResolvedCarrier(hit.carrier);
        // Make the lookup addressable: refresh/back/share keeps the result.
        // An auto-detected hit keeps "auto" in the URL, so a refresh shows the
        // picker as the user left it rather than switched to the match.
        const q = new URLSearchParams({ carrier: carrierSel, tracking: cleaned });
        window.history.replaceState(null, "", `/?${q}`);
        return;
      }

      if (carrierSel !== AUTO_CARRIER) {
        const f = failures[0];
        if (f && !f.ok) {
          setError(describeFailure(f, carrierSel));
          // A not_found AWB is often just one the carrier hasn't scanned yet —
          // offer to watch it so the user gets alerted once it appears.
          if (f.body.error === "not_found") setNotFound({ carrier: carrierSel, tracking: cleaned });
          else if (f.body.error === "rate_limited" || f.body.error === "upstream_error") {
            setUnloaded({ carrier: carrierSel, tracking: cleaned });
          }
        }
        return;
      }

      // Auto mode and nothing resolved. "Not found" and "not this carrier's
      // format" both mean the shipment isn't there; name every carrier we
      // asked, and only single out the ones we couldn't reach. Reporting one
      // carrier's failure here ("no shipment at Shiprocket") read as if that
      // was the only carrier checked.
      const failed = failures.filter((f): f is LookupOutcome & { ok: false } => !f.ok);
      const absent = (f: LookupOutcome & { ok: false }) => f.body.error === "not_found" || f.body.error === "invalid_input";
      const unreachable = failed.filter((f) => !absent(f));
      const checked = targets.filter((id) => !unreachable.some((f) => f.carrier === id));
      if (unreachable.length === 0) {
        setError({
          msg: `No shipment found with that number at ${listLabels(targets)}. If it was booked in the last day, pick the carrier and we can watch it for you.`,
          retry: false,
        });
        return;
      }
      const down = listLabels(unreachable.map((f) => f.carrier).filter(Boolean));
      setError({
        msg: checked.length
          ? `Not found at ${listLabels(checked)}. Couldn't reach ${down || "one carrier"} just now, so try again shortly.`
          : describeFailure(unreachable[0], unreachable[0].carrier || targets[0]).msg,
        retry: true,
      });
    } catch (err) {
      setError({ msg: err instanceof Error ? err.message : "Network error", retry: true });
    } finally {
      setLoading(false);
    }
  }, []);

  // Restore state on load from a ?carrier=&tracking= deep link; otherwise the
  // picker starts on auto-detect. (It used to restore the last carrier this
  // browser picked, which made the default look random.) Done async so no
  // setState runs synchronously inside the effect body.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.resolve();
      if (cancelled) return;
      const params = new URLSearchParams(window.location.search);
      const qCarrier = params.get("carrier") ?? "";
      const qTracking = (params.get("tracking") ?? "").trim();
      const initial = isKnownCarrier(qCarrier) ? qCarrier : AUTO_CARRIER;
      setCarrier(initial);
      if (qTracking) {
        setTracking(qTracking);
        void runLookup(initial, qTracking);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runLookup]);

  function chooseCarrier(id: string) {
    setCarrier(id);
  }

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    void runLookup(carrier, tracking);
  }

  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@graph": [
              {
                "@type": "WebApplication",
                name: "ShipTrack",
                url: "https://shiptrack.aswincloud.com",
                description:
                  `Free, open-source shipment tracking for ${CARRIER_IDS.map(carrierName).join(", ")} with optional alerts on status changes.`,
                applicationCategory: "BusinessApplication",
                operatingSystem: "Any",
                offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
                inLanguage: "en",
              },
              {
                "@type": "Organization",
                name: "ShipTrack",
                url: "https://shiptrack.aswincloud.com",
                logo: "https://shiptrack.aswincloud.com/apple-icon.svg",
                sameAs: ["https://github.com/Aswincloud/shiptrack"],
              },
            ],
          }),
        }}
      />
      <main style={{ maxWidth: 760, margin: "0 auto", padding: "64px 24px" }}>
      <header style={{ textAlign: "center", marginBottom: 40 }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            padding: "4px 12px",
            borderRadius: 999,
            background: "var(--accent-soft)",
            color: "var(--accent)",
            fontSize: 12,
            fontWeight: 600,
            marginBottom: 16,
            border: "1px solid var(--accent-soft)",
          }}
        >
          ✦ Free & open source
        </span>
        <h1
          style={{
            // Fixed 44px took four lines on a 320px phone.
            fontSize: "clamp(32px, 9vw, 44px)",
            fontWeight: 800,
            margin: "0 0 12px",
            letterSpacing: "-0.03em",
            background: "var(--hero-text-gradient)",
            WebkitBackgroundClip: "text",
            WebkitTextFillColor: "transparent",
            backgroundClip: "text",
            lineHeight: 1.1,
          }}
        >
          Track shipments,<br />get instant alerts
        </h1>
        <p style={{ color: "var(--muted-on-bg)", margin: 0, fontSize: 16, maxWidth: 480, marginInline: "auto" }}>
          Paste a tracking or AWB number from Blue Dart, Delhivery, DTDC, Amazon
          Shipping, Ekart and {CARRIER_IDS.length - 5} more couriers to see live status, then opt
          in to alerts when it changes.
        </p>
      </header>

      <form
        onSubmit={handleSubmit}
        className="track-form"
        style={{
          ...cardStyle,
          padding: 12,
          display: "flex",
          gap: 8,
          flexWrap: "wrap",
          marginBottom: 24,
          boxShadow: "var(--shadow-lg)",
        }}
      >
        <select
          value={carrier}
          onChange={(e) => chooseCarrier(e.target.value)}
          aria-label="Carrier"
          style={{ ...inputStyle, border: "none", background: "transparent", fontWeight: 500 }}
        >
          <option value={AUTO_CARRIER}>Auto-detect carrier</option>
          {CARRIER_IDS.map((id) => (
            <option key={id} value={id}>
              {id === "tpc" ? `${carrierName(id)} (TPC)` : carrierName(id)}
            </option>
          ))}
        </select>
        <input
          value={tracking}
          onChange={(e) => setTracking(e.target.value)}
          placeholder="Enter tracking / AWB number"
          aria-label="Tracking number"
          autoComplete="off"
          style={{ ...inputStyle, flex: 1, minWidth: 220, border: "none", background: "transparent", fontSize: 15 }}
        />
        <button type="submit" disabled={loading || !tracking.trim()} style={buttonStyle}>
          {loading ? "Tracking…" : "Track →"}
        </button>
      </form>


      {loading && <ResultSkeleton />}

      {error && (
        <div
          role="alert"
          style={{
            ...cardStyle,
            borderColor: "var(--danger-border)",
            background: "var(--danger-bg)",
            color: "var(--danger)",
            display: "flex",
            alignItems: "center",
            gap: 10,
            flexWrap: "wrap",
            marginBottom: 16,
          }}
        >
          <span aria-hidden style={{ fontSize: 16 }}>⚠</span>
          <span style={{ fontSize: 14, fontWeight: 500, flex: 1, minWidth: 200 }}>{error.msg}</span>
          {error.retry && (
            <button
              type="button"
              onClick={() => void runLookup(carrier, tracking)}
              style={{ ...buttonGhostStyle, padding: "7px 14px", fontSize: 13 }}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {notFound && (
        <div style={{ ...cardStyle, padding: 0, overflow: "hidden", marginBottom: 8 }}>
          <div
            style={{
              padding: "16px 20px",
              background: "var(--accent-soft)",
              borderBottom: "1px solid var(--border)",
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 15, marginBottom: 4 }}>
              Not in {labelForCarrier(notFound.carrier)}&rsquo;s system yet
            </div>
            <div style={{ fontSize: 13, color: "var(--fg-soft)", lineHeight: 1.5 }}>
              Freshly-booked shipments can take a few hours to a day to appear. Leave
              an email and we&rsquo;ll check this number every hour for the next couple
              of days — less often after that — and mail you as soon as it shows up,
              then on every change after.
            </div>
          </div>
          <div style={{ padding: "16px 20px 20px" }}>
            {/* Not NotifyForm: that one sends signed-out visitors to the signup
                page, which is a dead end for someone who came here from a
                shared link. This form takes an email from anyone and confirms
                it by mail. */}
            <WatchRequestForm
              carrier={notFound.carrier}
              carrierName={labelForCarrier(notFound.carrier)}
              trackingNumber={notFound.tracking}
              embedded
            />
          </div>
        </div>
      )}

      {unloaded && <NotifyForm carrier={unloaded.carrier} trackingNumber={unloaded.tracking} />}

      {result && (
        <>
          <div style={{ ...cardStyle, padding: 0, overflow: "hidden", boxShadow: "var(--shadow-md)" }}>
            <div
              style={{
                padding: "20px 24px",
                background: "linear-gradient(135deg, var(--accent-soft) 0%, var(--accent-wash) 100%)",
                borderBottom: "1px solid var(--border)",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                <div>
                  <div style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500, marginBottom: 4 }}>
                    {labelForCarrier(result.carrier).toUpperCase()} · WAYBILL
                    {carrier === AUTO_CARRIER && <span style={{ fontWeight: 400 }}> · auto-detected</span>}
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
                  url={`${typeof window !== "undefined" ? window.location.origin : ""}/track/${encodeURIComponent(result.carrier)}/${encodeURIComponent(result.trackingNumber)}`}
                  title={`Track ${result.trackingNumber}`}
                  text={`Tracking ${labelForCarrier(result.carrier)} shipment ${result.trackingNumber} — ${displayStatus(result.status, result.events[result.events.length - 1]?.description)}`}
                />
              </div>
            </div>

            <div style={{ padding: "8px 24px 20px" }}>
              <Timeline events={result.events} />
            </div>
          </div>

          {/* Nothing to be told about once it's delivered or returned. */}
          {result.status !== "delivered" && result.status !== "returned" && (
            <NotifyForm carrier={resolvedCarrier ?? result.carrier} trackingNumber={result.trackingNumber} />
          )}
        </>
      )}

      <footer style={{ marginTop: 64, textAlign: "center", color: "var(--muted-on-bg)", fontSize: 13 }}>
        <div style={{ display: "flex", justifyContent: "center", gap: 14, flexWrap: "wrap", marginBottom: 10 }}>
          <Link href="/couriers" style={{ color: "var(--muted-on-bg)" }}>Couriers</Link>
          <span style={{ color: "var(--muted-on-bg)" }}>·</span>
          <Link href="/faq" style={{ color: "var(--muted-on-bg)" }}>FAQ</Link>
          <span style={{ color: "var(--muted-on-bg)" }}>·</span>
          <Link href="/privacy" style={{ color: "var(--muted-on-bg)" }}>Privacy</Link>
          <span style={{ color: "var(--muted-on-bg)" }}>·</span>
          <Link href="/terms" style={{ color: "var(--muted-on-bg)" }}>Terms</Link>
          <span style={{ color: "var(--muted-on-bg)" }}>·</span>
          <a href="https://github.com/Aswincloud/shiptrack" style={{ color: "var(--muted-on-bg)" }}>GitHub</a>
        </div>
        <div>MIT licensed · made by <a href="mailto:aswin@aswincloud.com" style={{ color: "var(--muted-on-bg)" }}>Aswin</a></div>
      </footer>
    </main>
    </>
  );
}

interface Me {
  userId: string;
  email: string;
}

function NotifyForm({
  carrier,
  trackingNumber,
  embedded = false,
}: {
  carrier: string;
  trackingNumber: string;
  embedded?: boolean;
}) {
  // When embedded inside another card (e.g. the pre-track prompt), shed our own
  // card chrome so we don't double up borders/background.
  const outerStyle = embedded ? { padding: 16 } : { ...cardStyle, marginTop: 16 };
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [email, setEmail] = useState("");
  const [label, setLabel] = useState("");
  const [intervalSeconds, setIntervalSeconds] = useState<number>(DEFAULT_INTERVAL_SECONDS);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "err"; msg: string } | null>(null);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((r) => r.json())
      .then((b: Me | null) => {
        setMe(b);
        if (b?.email) setEmail(b.email);
      })
      .catch(() => setMe(null));
  }, []);

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim()) return;
    setSubmitting(true);
    setStatus(null);
    try {
      const res = await fetch("/api/watches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          carrier,
          trackingNumber,
          label: label.trim() || undefined,
          pollIntervalSeconds: intervalSeconds,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setStatus({ kind: "err", msg: body.message ?? body.error ?? "Failed to register watch" });
      } else if (body.duplicate) {
        setStatus({
          kind: "ok",
          msg:
            body.status === "pending_confirmation"
              ? `You already asked for alerts at ${email}. They start once it is confirmed from that email.`
              : `You're already watching this shipment for ${email}.`,
        });
      } else if (body.status === "pending_confirmation") {
        // Not your own account address — alerts don't start until whoever owns
        // that inbox clicks the confirmation link.
        setStatus({
          kind: "ok",
          msg: `Confirmation sent to ${email}. Alerts start once it is confirmed from that email.`,
        });
        setLabel("");
      } else {
        setStatus({ kind: "ok", msg: `Watching. You'll get an email at ${email} on status changes.` });
        setLabel("");
      }
    } catch (err) {
      setStatus({ kind: "err", msg: err instanceof Error ? err.message : "Network error" });
    } finally {
      setSubmitting(false);
    }
  }

  if (me === undefined) return null;

  // No account needed: the same email/WhatsApp form as the share page. This
  // used to be a "Create an account / Sign in" box, so a visitor who only
  // wanted one parcel's alerts had to register first, and mostly didn't.
  if (me === null) {
    const parcel = { carrier, tracking: trackingNumber };
    return (
      <div style={outerStyle}>
        <WatchRequestForm carrier={carrier} carrierName={labelForCarrier(carrier)} trackingNumber={trackingNumber} mode="changes" />
        <div style={{ marginTop: 14, fontSize: 13, color: "var(--muted)" }}>
          Tracking several parcels? <Link href={withParcel("/signup", parcel)}>Create an account</Link> or{" "}
          <Link href={withParcel("/login", parcel)}>sign in</Link> to keep them in one place.
        </div>
      </div>
    );
  }

  return (
    <div style={outerStyle}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 4 }}>
        <span
          aria-hidden
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            background: "var(--accent-soft)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: "var(--accent)",
            fontSize: 16,
          }}
        >
          🔔
        </span>
        <div>
          <div style={{ fontWeight: 600, fontSize: 15 }}>Notify me on changes</div>
          <div style={{ color: "var(--muted)", fontSize: 12 }}>Unsubscribe link in every email.</div>
        </div>
      </div>
      <form onSubmit={handle} style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            aria-label="Email address for alerts"
            autoComplete="email"
            required
            style={{ ...inputStyle, flex: 2, minWidth: 200 }}
          />
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (optional)"
            aria-label="Label for this shipment"
            maxLength={80}
            style={{ ...inputStyle, flex: 1, minWidth: 140 }}
          />
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ fontSize: 12, color: "var(--muted)", fontWeight: 500 }}>Check</span>
          <IntervalPicker value={intervalSeconds} onChange={setIntervalSeconds} />
          <button type="submit" disabled={submitting || !email.trim()} style={{ ...buttonStyle, marginLeft: "auto" }}>
            {submitting ? "Saving…" : "Notify me"}
          </button>
        </div>
      </form>
      {status && (
        <div
          role={status.kind === "ok" ? "status" : "alert"}
          style={{
            marginTop: 14,
            padding: "10px 14px",
            borderRadius: 10,
            fontSize: 13,
            fontWeight: 500,
            background: status.kind === "ok" ? "var(--success-bg)" : "var(--danger-bg)",
            border: `1px solid ${status.kind === "ok" ? "var(--success-border)" : "var(--danger-border)"}`,
            color: status.kind === "ok" ? "var(--success)" : "var(--danger)",
          }}
        >
          {status.msg}
        </div>
      )}
    </div>
  );
}

