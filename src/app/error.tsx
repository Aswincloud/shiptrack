"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonStyle } from "./styles";

// Shown in place of a page that threw while rendering (the database or a
// courier lookup failing in a way the page didn't expect). Without this file
// Next replaces the whole page with its own unstyled "Application error" text
// and no way to retry. The header and footer stay, since they belong to the
// layout above this boundary. Plain markup that reads well in both looks.
//
// `retry` (Next 16.3+), not `reset`: these pages fail on the server, and
// reset only re-renders what the browser already holds, so the same failure
// would come straight back. retry fetches the page again.
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  // A server error arrives as an Error with a digest matching the server log;
  // something thrown in the browser may be any value.
  const digest = error instanceof Error ? (error as Error & { digest?: unknown }).digest : undefined;

  return (
    <main style={{ maxWidth: 720, margin: "0 auto", padding: "64px 24px" }} role="alert">
      <h1 style={{ fontSize: 32, fontWeight: 700, margin: "0 0 8px", letterSpacing: "-0.02em" }}>That didn’t work</h1>
      <p style={{ color: "var(--muted)", margin: "0 0 24px", fontSize: 17 }}>
        Something went wrong on our side while loading this page. Trying again usually fixes it.
      </p>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          onClick={() => retry()}
          style={buttonStyle}
        >
          Try again
        </button>
        <Link href="/">Back to the start</Link>
      </div>
      {typeof digest === "string" && digest && (
        <p style={{ color: "var(--muted)", margin: "24px 0 0", fontSize: 13 }}>
          If it keeps happening, tell us this reference: <code>{digest}</code>
        </p>
      )}
    </main>
  );
}
