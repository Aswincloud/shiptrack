"use client";

import { useCallback, useEffect, useState } from "react";
import type { TrackingResult } from "@/carriers/types";
import { AUTO_CARRIER, detectRounds, likelyCarriers } from "@/carriers/detect";
import { CARRIER_IDS, carrierName, isCarrierId } from "@/carriers/names";
import { headline, toneOf } from "@/lib/journey";
import { rememberParcel, type RecentParcel } from "@/lib/recent";
import { LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";
import { CourierList } from "./components/CourierList";
import { lookupDone } from "./components/CourierNotice";
import { KeepChatClear } from "./components/KeepChatClear";
import { NotifyForm } from "./components/NotifyForm";
import { ParcelAnswer } from "./components/ParcelAnswer";
import { ParcelDetails } from "./components/ParcelDetails";
import { RecentParcels } from "./components/RecentParcels";
import { WatchRequestForm } from "./components/WatchRequestForm";

const labelForCarrier = carrierName;
function isKnownCarrier(id: string): boolean {
  return id === AUTO_CARRIER || isCarrierId(id);
}
function listLabels(ids: string[], join: "and" | "or" = "and"): string {
  const names = ids.map(labelForCarrier);
  return names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} ${join} ${names[names.length - 1]}`;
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

type UiError = { title: string; msg: string; retry: boolean };

// Turn API error codes into copy a person can act on. Carrier-specific
// invalid_input messages are already good, so those pass through.
function describeFailure(f: LookupOutcome & { ok: false }, carrierId: string): UiError {
  const name = labelForCarrier(carrierId);
  switch (f.body.error) {
    case "not_found":
      return {
        title: "Nothing found yet",
        msg: `${name} doesn’t know this number. A parcel booked today can take from a few hours to a day to show up. Check the number, or let us tell you when it appears.`,
        retry: false,
      };
    case "invalid_input":
      return { title: "That number doesn’t fit", msg: f.body.message ?? `It isn’t shaped like a ${name} number. Check for a missing or extra character.`, retry: false };
    case "rate_limited":
      // Our own per-visitor cap (DTDC, India Post) is not the carrier's doing
      // and doesn't clear in a minute, so say what the API said.
      if (f.body.message === LOOKUP_LIMITED_MESSAGE) return { title: "Too many lookups", msg: LOOKUP_LIMITED_MESSAGE, retry: false };
      return { title: "Too many lookups", msg: `${name} is limiting lookups right now. Try again in a minute.`, retry: true };
    case "upstream_error":
      return { title: `Couldn’t reach ${name}`, msg: "Their site isn’t answering properly. Try again shortly.", retry: true };
    case "network":
      return { title: "No connection", msg: "Check your internet connection and try again.", retry: true };
    default:
      return { title: "That didn’t work", msg: f.body.message ?? "Something went wrong on our side. Try again.", retry: true };
  }
}

export function Home() {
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
  // Auto-detect asked these and nobody knew the number: the visitor can say
  // which courier it is and be told when it shows up.
  const [askedAll, setAskedAll] = useState<{ carriers: string[]; tracking: string } | null>(null);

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
    setAskedAll(null);

    // Carriers asked together, then any worth asking only if those all miss.
    const rounds = carrierSel === AUTO_CARRIER ? detectRounds(cleaned) : [[carrierSel]];
    const targets = rounds.flat();
    if (targets.length === 0) {
      setError({
        title: "That number doesn’t fit",
        msg: "It isn’t shaped like a number from any courier we know. Check for a missing or extra character.",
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
        rememberParcel({ carrier: hit.carrier, tracking: hit.result.trackingNumber, answer: headline(hit.result), at: Date.now() });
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
          title: "Nothing found yet",
          msg: `We asked ${listLabels(targets, "and")}. If it was booked in the last day it may not be in their system yet. Tell us the courier and we’ll let you know when it shows up.`,
          retry: false,
        });
        setAskedAll({ carriers: targets, tracking: cleaned });
        return;
      }
      const down = listLabels(unreachable.map((f) => f.carrier).filter(Boolean));
      setError(
        checked.length
          ? {
              title: `Couldn’t reach ${down || "every courier"}`,
              msg: `${listLabels(checked, "and")} ${checked.length === 1 ? "doesn’t" : "don’t"} know this number. Try again shortly to check the rest.`,
              retry: true,
            }
          : describeFailure(unreachable[0], unreachable[0].carrier || targets[0]),
      );
    } catch (err) {
      setError({ title: "That didn’t work", msg: err instanceof Error ? err.message : "Something went wrong. Try again.", retry: true });
    } finally {
      setLoading(false);
      lookupDone();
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

  // Nothing looked up yet: the big question and the list of couriers.
  const fresh = !loading && !error && !result && !notFound && !unloaded;
  const likely = likelyCarriers(tracking);

  function chooseCarrier(id: string) {
    setCarrier(id);
  }

  function lookAgain(p: RecentParcel) {
    setCarrier(p.carrier);
    setTracking(p.tracking);
    window.scrollTo({ top: 0 });
    void runLookup(p.carrier, p.tracking);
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
      <main>
        <section className="band" data-tone={result ? toneOf(result.status) : notFound || askedAll ? "waiting" : undefined}>
          <div className={`wrap ask${fresh ? "" : " compact"}`}>
            {fresh && <h1>Where’s my parcel?</h1>}
            <form onSubmit={handleSubmit} className="find">
              <div className="find-row">
                <input
                  value={tracking}
                  onChange={(e) => setTracking(e.target.value)}
                  placeholder="Tracking number"
                  aria-label="Tracking number"
                  autoComplete="off"
                  autoCapitalize="characters"
                  spellCheck={false}
                />
                <button type="submit" disabled={loading || !tracking.trim()}>
                  {loading ? "Looking…" : "Find it"}
                </button>
              </div>
              <label className="find-courier">
                Courier
                <select value={carrier} onChange={(e) => chooseCarrier(e.target.value)} aria-label="Carrier">
                  <option value={AUTO_CARRIER}>Work it out from the number</option>
                  {CARRIER_IDS.map((id) => (
                    <option key={id} value={id}>
                      {id === "tpc" ? `${carrierName(id)} (TPC)` : carrierName(id)}
                    </option>
                  ))}
                </select>
              </label>
            </form>
            {fresh && (
              <p className="hint" aria-live="polite">
                {carrier !== AUTO_CARRIER || likely.length === 0
                  ? "Paste the number from your message or receipt. It’s free, and you don’t need an account."
                  : likely.length === 1
                    ? `That looks like ${labelForCarrier(likely[0])}.`
                    : `${listLabels(likely)} use numbers like that. We’ll ask them all.`}
              </p>
            )}
          </div>

          {loading && (
            <div className="wrap answer" role="status">
              <h1 className="looking">Looking for it</h1>
              <p>Asking the courier. This usually takes a few seconds.</p>
            </div>
          )}
          {error && (
            <div className="wrap answer" role="alert">
              <h1>{error.title}</h1>
              <p>{error.msg}</p>
              {error.retry && (
                <div className="chips">
                  <button type="button" onClick={() => void runLookup(carrier, tracking)}>
                    Try again
                  </button>
                </div>
              )}
              {askedAll && (
                <div className="chips" role="group" aria-label="Which courier is it?">
                  {askedAll.carriers.map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        setAskedAll(null);
                        setCarrier(id);
                        setNotFound({ carrier: id, tracking: askedAll.tracking });
                        setError(null);
                      }}
                    >
                      {labelForCarrier(id)}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {notFound && !error && (
            <div className="wrap answer">
              <h1>We’ll watch for it</h1>
              <p>
                Leave your email below and we’ll check {labelForCarrier(notFound.carrier)} for {notFound.tracking} until it shows up.
              </p>
            </div>
          )}
          {result && <ParcelAnswer result={result} />}
        </section>

        {fresh && <RecentParcels onPick={lookAgain} />}
        {fresh && <CourierList likely={carrier === AUTO_CARRIER ? likely : []} />}

        {notFound && (
          <div className="wrap under single">
            {/* Not NotifyForm: this one is for a parcel the courier doesn't
                know yet, and says so. */}
            <KeepChatClear>
              <WatchRequestForm key={notFound.carrier} carrier={notFound.carrier} carrierName={labelForCarrier(notFound.carrier)} trackingNumber={notFound.tracking} />
            </KeepChatClear>
          </div>
        )}
        {unloaded && (
          <div className="wrap under single">
            <KeepChatClear>
              <NotifyForm carrier={unloaded.carrier} trackingNumber={unloaded.tracking} />
            </KeepChatClear>
          </div>
        )}
        {result && (
          <ParcelDetails
            result={result}
            carrierName={labelForCarrier(result.carrier)}
            shareUrl={`${typeof window !== "undefined" ? window.location.origin : ""}/track/${encodeURIComponent(result.carrier)}/${encodeURIComponent(result.trackingNumber)}`}
            // Nothing to be told about once it's delivered or returned.
            alerts={
              result.status !== "delivered" && result.status !== "returned" ? (
                <NotifyForm carrier={resolvedCarrier ?? result.carrier} trackingNumber={result.trackingNumber} />
              ) : undefined
            }
          />
        )}
        {!fresh && !loading && <RecentParcels current={result ? { carrier: resolvedCarrier ?? result.carrier, tracking: result.trackingNumber } : undefined} onPick={lookAgain} />}
      </main>
    </>
  );
}
