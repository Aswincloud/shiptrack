"use client";

import { useState } from "react";
import Link from "next/link";
import { inputStyle, buttonStyle, cardStyle, pageWrapStyle } from "../styles";

export default function ForgotPage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handle(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/forgot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      // The API answers 200 whether or not the address has an account. Anything
      // else means the request itself didn't get through, and saying "a link is
      // on its way" then would leave someone waiting for mail that isn't coming.
      if (!res.ok) throw new Error("request failed");
      setSent(true);
    } catch {
      setError("We couldn't send the request. Check your connection and try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main style={pageWrapStyle}>
      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>Forgot password</h1>
      <p style={{ color: "var(--muted-on-bg)", margin: "0 0 28px", fontSize: 15 }}>
        Enter your account email — we&apos;ll send a reset link.
      </p>
      {sent ? (
        <div role="status" style={cardStyle}>
          <p style={{ margin: 0 }}>If that email is registered, a reset link is on its way.</p>
          <p style={{ marginTop: 16 }}><Link href="/login">Back to sign in</Link></p>
        </div>
      ) : (
        <form onSubmit={handle} style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12 }}>
          <label style={{ display: "flex", flexDirection: "column", gap: 6, fontSize: 13, color: "var(--muted)" }}>
            Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              style={inputStyle}
            />
          </label>
          <button type="submit" disabled={submitting} style={buttonStyle}>
            {submitting ? "Sending…" : "Send reset link"}
          </button>
          {error && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>}
        </form>
      )}
    </main>
  );
}
