"use client";

import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { inputStyle, buttonStyle, cardStyle, pageWrapStyle } from "../styles";
import { SsoButtons } from "../components/SsoButtons";
import { rememberSignupPassword } from "@/lib/signup-password";
import { afterLoginPath, parcelFrom, withParcel } from "@/lib/after-login";

function LoginInner() {
  const router = useRouter();
  const params = useSearchParams();
  const oauthError = params.get("oauth_error");
  // The parcel they were looking at, if they came from one (see after-login.ts).
  const parcel = parcelFrom(params);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(
    oauthError
      ? `Sign-in via the provider didn't complete (${oauthError.replace(/_/g, " ")}). Try again or use email + password.`
      : null,
  );

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (res.ok) {
        router.push(afterLoginPath(parcel));
        // The header lives in the root layout, which a client-side navigation
        // keeps as it was rendered: without this it went on offering "Sign in /
        // Sign up" above the next page until the page was reloaded.
        router.refresh();
        return;
      }
      if (res.status === 403) {
        const body = await res.json().catch(() => ({}));
        if (body.requiresVerification) {
          // The password just matched this unverified account; send it with the
          // code so /verify doesn't have to ask for one again.
          rememberSignupPassword(email, password);
          router.push(withParcel(`/verify?email=${encodeURIComponent(email)}`, parcel));
          return;
        }
      }
      const body = await res.json().catch(() => ({}));
      setError(body.error === "invalid_credentials" ? "Wrong email or password." : (body.error ?? "Login failed"));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={pageWrapStyle}>
      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>Welcome back</h1>
      <p style={{ color: "var(--muted-on-bg)", margin: "0 0 28px", fontSize: 15 }}>Sign in to manage your shipment alerts.</p>
      <SsoButtons verb="Sign in" parcel={parcel} />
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
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            style={inputStyle}
            autoComplete="current-password"
          />
        </label>
        <button type="submit" disabled={submitting} style={buttonStyle}>
          {submitting ? "Signing in…" : "Sign in"}
        </button>
        {error && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>}
      </form>
      <p style={{ marginTop: 16, color: "var(--muted-on-bg)", fontSize: 14, display: "flex", justifyContent: "space-between" }}>
        <Link href={withParcel("/signup", parcel)}>Create account</Link>
        <Link href="/forgot">Forgot password?</Link>
      </p>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginInner />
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
