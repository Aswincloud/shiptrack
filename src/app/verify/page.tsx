"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { inputStyle, buttonStyle, buttonGhostStyle, cardStyle, pageWrapStyle } from "../styles";
import { PasswordStrength } from "../components/PasswordStrength";
import { clearSignupPassword, takeSignupPassword } from "@/lib/signup-password";
import { afterLoginPath, parcelFrom, withParcel, type Parcel } from "@/lib/after-login";

const MIN_PASSWORD = 8;

function VerifyInner({ email, parcel }: { email: string; parcel: Parcel | null }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  // The password typed on /signup (or /login) in this tab, carried over in
  // memory: undefined until checked, null when there is none.
  const [carried, setCarried] = useState<string | null | undefined>(undefined);
  // Asked for when nothing was carried over (another browser, a reload).
  const [chosen, setChosen] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [verified, setVerified] = useState(false); // on the way to the dashboard
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const submittedFor = useRef<string | null>(null); // dedupe: prevent double-submit for the same code
  const inputRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  // Take the carried password out of sessionStorage once; from here on it is
  // only held in this component's state. (A second run, as in React's dev
  // double-invoke, finds nothing and keeps what the first one took.)
  useEffect(() => {
    const p = takeSignupPassword(email);
    // A one-time read of browser-only state; it can't be known during the server render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setCarried((prev) => p ?? prev ?? null);
  }, [email]);

  const askPassword = carried === null;
  const password = carried ?? (askPassword ? chosen : undefined);

  async function submit(value: string) {
    if (value.length !== 6) return;
    if (askPassword && chosen.length < MIN_PASSWORD) {
      setError(`Choose a password of at least ${MIN_PASSWORD} characters, then tap Verify.`);
      passwordRef.current?.focus();
      return;
    }
    if (submittedFor.current === value) return;
    submittedFor.current = value;
    setError(null);
    setInfo(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // With a password, the server sets it on the still-unverified account,
        // replacing anything a sign-up form left pending.
        body: JSON.stringify(password !== undefined ? { email, code: value, password } : { email, code: value }),
      });
      if (res.ok) {
        // Only this address's hand-off; the page's own copy goes with the page.
        clearSignupPassword(email);
        setVerified(true);
        router.push(afterLoginPath(parcel)); // back to the parcel they came from, if any
        router.refresh(); // header: signed-in links (see login)
        return;
      }
      const body = await res.json().catch(() => ({}));
      const errCode = body.error as string | undefined;
      if (errCode === "invalid_code") {
        setError("That code didn't match. Try again.");
        setCode("");
        inputRef.current?.focus();
      } else if (errCode === "expired") {
        setError("That code has expired. Tap “Resend code”.");
        setCode("");
      } else if (errCode === "too_many_attempts") {
        // No new code goes out until the current one expires (10 minutes).
        setError("Too many attempts. Wait 10 minutes, then tap “Resend code” for a new one.");
        setCode("");
      } else if (errCode === "weak_password") {
        // The code wasn't used up; keep it and ask for a longer password.
        setError(`That password is too short. Choose one with at least ${MIN_PASSWORD} characters, then tap Verify.`);
        if (!askPassword) setCarried(null);
        submittedFor.current = null;
        // The field may only render with this update; focus it once it has.
        setTimeout(() => passwordRef.current?.focus(), 0);
      } else {
        setError(errCode ?? "Verification failed");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
      setCode("");
    } finally {
      setSubmitting(false);
    }
  }

  // Reset the dedupe key whenever the input shrinks below 6 — that means the
  // user cleared or backspaced after a failed attempt, so a fresh 6 digits
  // (even if identical) should re-submit.
  useEffect(() => {
    if (code.length < 6) submittedFor.current = null;
  }, [code]);

  // Auto-submit as soon as 6 digits are entered, but only with a carried-over
  // password. When the password field is shown, the person taps Verify, so a
  // password (or a browser autofill) is never sent before they confirm it.
  useEffect(() => {
    if (code.length !== 6 || submitting || typeof carried !== "string") return;
    submit(code);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, carried]);

  async function handleForm(e: React.FormEvent) {
    e.preventDefault();
    await submit(code);
  }

  async function resend() {
    setError(null);
    setInfo(null);
    setResending(true);
    try {
      const res = await fetch("/api/auth/resend-otp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      // The route answers 200 whether or not an email went out (see resend-otp),
      // so don't promise that one did.
      if (res.ok) setInfo("Request received. If a new code can be sent now, it will arrive in a minute or so.");
      else {
        const body = await res.json().catch(() => ({}));
        setError(body.error === "cooldown" ? "Wait a minute before requesting another code." : "Couldn't resend.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setResending(false);
    }
  }

  return (
    <main style={pageWrapStyle}>
      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>Verify your email</h1>
      <p style={{ color: "var(--muted-on-bg)", margin: "0 0 28px", fontSize: 15 }}>
        We sent a 6-digit code to <strong style={{ color: "var(--fg)" }}>{email}</strong>.
        {askPassword && " Enter it and choose the password for your account."}
      </p>
      <form onSubmit={handleForm} style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 12 }}>
        <input
          ref={inputRef}
          inputMode="numeric"
          pattern="\d{6}"
          maxLength={6}
          required
          autoFocus
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          placeholder="000000"
          aria-label="6-digit code"
          autoComplete="one-time-code"
          style={{ ...inputStyle, fontSize: 24, letterSpacing: 6, textAlign: "center" }}
        />
        {askPassword && (
          <label style={labelStyle}>
            Choose your password
            <input
              ref={passwordRef}
              type="password"
              required
              minLength={MIN_PASSWORD}
              maxLength={200}
              value={chosen}
              // The request in flight already holds the value; don't let it drift from what was sent.
              disabled={submitting || verified}
              onChange={(e) => {
                setChosen(e.target.value);
                submittedFor.current = null; // a new password may retry the same code
              }}
              style={inputStyle}
              autoComplete="new-password"
            />
            <PasswordStrength password={chosen} />
            <span style={{ color: "var(--muted)", fontSize: 12, marginTop: 4 }}>
              At least {MIN_PASSWORD} characters. This is the password you&apos;ll sign in with.
            </span>
          </label>
        )}
        <button type="submit" disabled={submitting || verified || code.length !== 6} style={buttonStyle}>
          {submitting ? "Verifying…" : "Verify"}
        </button>
        <button type="button" onClick={resend} disabled={resending} style={buttonGhostStyle}>
          {resending ? "Sending…" : "Resend code"}
        </button>
        {error && <div role="alert" style={{ color: "var(--danger)", fontSize: 13 }}>{error}</div>}
        {info && <div role="status" style={{ color: "var(--success)", fontSize: 13 }}>{info}</div>}
      </form>
    </main>
  );
}

const labelStyle: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 6,
  fontSize: 13,
  color: "var(--muted)",
};

// Keyed by address: a different ?email= gets fresh state, so a password carried
// over for one address can never be sent with another address's code.
function VerifyForEmail() {
  const params = useSearchParams();
  const email = params.get("email") ?? "";
  const parcel = parcelFrom(params);
  // Opened without an address (a bookmarked or hand-typed /verify): there is
  // no code to check against, and the page used to read "We sent a 6-digit
  // code to ." with a form that could only fail.
  if (!email.trim()) {
    return (
      <main style={pageWrapStyle}>
        <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>Verify your email</h1>
        <div style={cardStyle}>
          <p style={{ margin: 0 }}>
            This page needs the address you signed up with. <Link href={withParcel("/login", parcel)}>Sign in</Link> and we&apos;ll send
            a fresh code, or <Link href={withParcel("/signup", parcel)}>create an account</Link>.
          </p>
        </div>
      </main>
    );
  }
  return <VerifyInner key={email} email={email} parcel={parcel} />;
}

export default function VerifyPage() {
  return (
    <Suspense>
      <VerifyForEmail />
    </Suspense>
  );
}
