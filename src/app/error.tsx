"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonStyle } from "./styles";

// Shown in place of a page that threw while rendering (the database or a
// courier lookup failing in a way the page didn't expect). Without this file
// Next replaces the whole page with its own unstyled "Application error" text
// and no way to retry. The header and footer stay, since they belong to the
// layout above this boundary. Plain markup that reads well in both looks.
export default function PageError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "64px 24px" }} role="alert">
      <h1 style={{ fontSize: 32, fontWeight: 700, margin: "0 0 8px", letterSpacing: "-0.02em" }}>That didn’t work</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 24px", fontSize: 17 }}>
        Something went wrong on our side while loading this page. Trying again usually fixes it.
      </p>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={reset}
          style={buttonStyle}
        >
          Try again
        </button>
        <Link href="/">Back to the start</Link>
      </div>
      {error.digest && (
        <p style={{ color: "var(--muted)", margin: "24px 0 0", fontSize: 13 }}>
          If it keeps happening, tell us this reference: <code>{error.digest}</code>
        </p>
      )}
    </main>
  );
}
