"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { buttonStyle, cardStyle, pageWrapStyle } from "../styles";

type State =
  | { kind: "ready" }
  | { kind: "working" }
  | { kind: "ok"; email: string }
  | { kind: "error"; message: string };

function ConfirmInner() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [state, setState] = useState<State>(
    token ? { kind: "ready" } : { kind: "error", message: "This link is missing its token." },
  );

  // Nothing changes until the button is pressed. This page used to confirm as
  // soon as it loaded, so anything that merely opened the link (a mail
  // scanner previewing it, a mis-tap on a message the reader never asked for)
  // moved the account onto this address. Same rule as the alert links: opening
  // shows a button, pressing it acts.
  async function confirm() {
    setState({ kind: "working" });
    try {
      const res = await fetch("/api/auth/confirm-email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        setState({ kind: "ok", email: body.email ?? "" });
      } else if (body.error === "email_taken") {
        setState({ kind: "error", message: "That email is now in use by another account." });
      } else {
        setState({ kind: "error", message: "This confirmation link is invalid or has expired." });
      }
    } catch {
      setState({ kind: "error", message: "Network error. Please try again." });
    }
  }

  return (
    <main style={pageWrapStyle}>
      <h1 style={{ fontSize: 28, fontWeight: 700, marginBottom: 6, letterSpacing: "-0.02em" }}>
        Confirm email change
      </h1>
      <div style={{ ...cardStyle, display: "flex", flexDirection: "column", gap: 14 }}>
        {state.kind === "ready" && (
          <>
            <p style={{ margin: 0, fontSize: 15 }}>
              Someone asked to move a ShipTrack account to this email address. If that was you, confirm it
              below. If it wasn&apos;t, close this page and nothing will change.
            </p>
            <button type="button" onClick={confirm} style={buttonStyle}>
              Yes, use this email
            </button>
          </>
        )}
        {state.kind === "working" && (
          <p role="status" style={{ color: "var(--muted)", margin: 0, fontSize: 15 }}>Confirming…</p>
        )}
        {state.kind === "ok" && (
          <>
            <p style={{ margin: 0, fontSize: 15 }}>
              Your email is now{" "}
              <strong style={{ color: "var(--fg)" }}>{state.email}</strong>. Sign in with it from now on.
            </p>
            <Link href="/login" style={{ ...buttonStyle, textAlign: "center", textDecoration: "none" }}>
              Go to sign in
            </Link>
          </>
        )}
        {state.kind === "error" && (
          <>
            <p role="alert" style={{ color: "var(--danger)", margin: 0, fontSize: 15 }}>{state.message}</p>
            <Link href="/settings" style={{ ...buttonStyle, textAlign: "center", textDecoration: "none" }}>
              Back to settings
            </Link>
          </>
        )}
      </div>
    </main>
  );
}

export default function ConfirmEmailPage() {
  return (
    <Suspense>
      <ConfirmInner />
    </Suspense>
  );
}
