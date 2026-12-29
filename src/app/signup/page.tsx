"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { inputStyle, buttonStyle, cardStyle, pageWrapStyle } from "../styles";
import { SsoButtons } from "../components/SsoButtons";
import { PasswordStrength } from "../components/PasswordStrength";
import { rememberSignupPassword } from "@/lib/signup-password";
import { parcelFrom, withParcel } from "@/lib/after-login";
import { carrierName } from "@/carriers/names";

function SignupInner() {
  const router = useRouter();
  // The parcel they were looking at, if they came from one (see after-login.ts).
  const parcel = parcelFrom(useSearchParams());
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (res.status === 202) {
        // Sent with the code on /verify (this tab only), so the password that
        // takes effect is the one chosen by whoever holds the inbox.
        rememberSignupPassword(email, password);
        router.push(withParcel(`/verify?email=${encodeURIComponent(email)}`, parcel));
        return;
      }
      const body = await res.json().catch(() => ({}));
      setError(body.error ?? "Signup failed");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={pageWrapStyle}>
      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>Create account</h1>
      <p style={{ color: "var(--muted-on-bg)", margin: "0 0 28px", fontSize: 15 }}>
        {parcel
          ? `Then we'll take you back to shipment ${parcel.tracking} (${carrierName(parcel.carrier)}).`
          : "Sign up to track shipments and get alerts."}
      </p>
      <SsoButtons verb="Sign up" parcel={parcel} />
      <form onSubmit={handle} style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12 }}>
        <label style={labelStyle}>
          Email
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            style={inputStyle}
            autoComplete="email"
          />
        </label>
        <label style={labelStyle}>
          Password
          <input
            type="password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
            autoComplete="new-password"
          />
          <PasswordStrength password={password} />
          <span style={{ color: "var(--muted)", fontSize: 12, marginTop: 4 }}>At least 8 characters.</span>
        </label>
        <button type="submit" disabled={submitting} style={buttonStyle}>
          {submitting ? "Creating…" : "Create account"}
        </button>
        {error && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>}
      </form>
      <p style={{ marginTop: 16, color: "var(--muted-on-bg)", fontSize: 14 }}>
        Already have an account? <Link href={withParcel("/login", parcel)}>Sign in</Link>
      </p>
    </main>
  );
}

export default function SignupPage() {
  return (
    <Suspense>
      <SignupInner />
    </Suspense>
  );
}

const labelStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  fontSize: 13,
  color: "var(--muted)",
};
