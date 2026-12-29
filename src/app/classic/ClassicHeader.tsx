// Part of the old look, kept for people who prefer it (see src/lib/look.ts).
// A frozen copy: fix bugs here only if they matter before the folder is deleted.
import Link from "next/link";

export function ClassicHeader({ signedIn }: { signedIn: boolean }) {
  return (
    <nav
      style={{
        display: "flex",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
        padding: "16px clamp(12px, 4vw, 24px)",
        borderBottom: "1px solid var(--border)",
        background: "var(--nav-bg)",
        backdropFilter: "blur(12px)",
        WebkitBackdropFilter: "blur(12px)",
        position: "sticky",
        top: 0,
        zIndex: 10,
        fontSize: 14,
      }}
    >
      <Link
        href="/"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          fontWeight: 700,
          fontSize: 16,
          color: "var(--fg)",
          textDecoration: "none",
          letterSpacing: "-0.02em",
          whiteSpace: "nowrap",
        }}
      >
        <span
          aria-hidden
          style={{
            width: 28,
            height: 28,
            borderRadius: 8,
            background: "var(--accent-gradient)",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#fff",
            fontSize: 14,
            fontWeight: 700,
            boxShadow: "var(--shadow-md)",
          }}
        >
          S
        </span>
        ShipTrack
      </Link>
      <div style={{ display: "flex", gap: 4, alignItems: "center", whiteSpace: "nowrap" }}>
        {signedIn ? (
          <>
            <Link
              href="/dashboard"
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                color: "var(--fg-soft)",
                textDecoration: "none",
                fontWeight: 500,
                transition: "background 0.15s",
              }}
            >
              Dashboard
            </Link>
            <Link
              href="/settings"
              aria-label="Settings"
              style={{
                padding: "8px 10px",
                borderRadius: 8,
                color: "var(--fg-soft)",
                textDecoration: "none",
                fontWeight: 500,
                display: "inline-flex",
                alignItems: "center",
              }}
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </Link>
            <form action="/api/auth/logout" method="POST" style={{ display: "inline" }}>
              <button
                type="submit"
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--muted)",
                  cursor: "pointer",
                  font: "inherit",
                  fontWeight: 500,
                  padding: "8px 14px",
                  borderRadius: 8,
                }}
              >
                Sign out
              </button>
            </form>
          </>
        ) : (
          <>
            <Link
              href="/login"
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                color: "var(--fg-soft)",
                textDecoration: "none",
                fontWeight: 500,
              }}
            >
              Sign in
            </Link>
            <Link
              href="/signup"
              style={{
                padding: "8px 14px",
                borderRadius: 8,
                background: "var(--accent-gradient)",
                color: "#fff",
                textDecoration: "none",
                fontWeight: 500,
                boxShadow: "var(--shadow-md)",
              }}
            >
              Sign up
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}
