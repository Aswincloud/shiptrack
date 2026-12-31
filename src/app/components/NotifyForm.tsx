"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { carrierName } from "@/carriers/names";
import { withParcel } from "@/lib/after-login";
import { inputStyle, buttonStyle } from "../styles";
import { FormNote } from "./FormNote";
import { IntervalPicker } from "./IntervalPicker";
import { WatchRequestForm } from "./WatchRequestForm";

const DEFAULT_INTERVAL_SECONDS = 15 * 60;

interface Me {
  userId: string;
  email: string;
}

export function NotifyForm({
  carrier,
  trackingNumber,
}: {
  carrier: string;
  trackingNumber: string;
}) {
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
      <section>
        <WatchRequestForm carrier={carrier} carrierName={carrierName(carrier)} trackingNumber={trackingNumber} mode="changes" />
        <p style={{ margin: "14px 0 0", fontSize: 15, color: "var(--muted)" }}>
          Tracking several parcels? <Link href={withParcel("/signup", parcel)}>Create an account</Link> or{" "}
          <Link href={withParcel("/login", parcel)}>sign in</Link> to keep them in one place.
        </p>
      </section>
    );
  }

  return (
    <section>
      <h2>Tell me when it moves</h2>
      <form onSubmit={handle} style={{ display: "grid", gap: 10 }}>
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="Your email"
          aria-label="Email address for alerts"
          autoComplete="email"
          required
          style={inputStyle}
        />
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          placeholder="What’s in it? (optional)"
          aria-label="Name for this parcel"
          maxLength={80}
          style={inputStyle}
        />
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <span style={{ color: "var(--muted)" }}>Check</span>
          <IntervalPicker value={intervalSeconds} onChange={setIntervalSeconds} style={{ fontSize: 16 }} />
        </div>
        <button type="submit" disabled={submitting || !email.trim()} style={buttonStyle}>
          {submitting ? "Turning on…" : "Turn on alerts"}
        </button>
      </form>
      {status && <FormNote kind={status.kind}>{status.msg}</FormNote>}
    </section>
  );
}
