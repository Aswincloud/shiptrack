import type { Metadata, Viewport } from "next";
import Link from "next/link";
import Script from "next/script";
import { Inter } from "next/font/google";
import { getEnvAsync } from "@/lib/env";
import { readSessionFromCookies } from "@/lib/auth";
import "./globals.css";

const CHATWOOT_BASE_URL = "https://support.aswincloud.com";
const CHATWOOT_WEBSITE_TOKEN = "ZusuzaWiv6NVzZB6hHLa7WmF";

export const dynamic = "force-dynamic";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const SITE_URL = "https://shiptrack.aswincloud.com";
const SITE_NAME = "ShipTrack";
const TITLE = "ShipTrack — Free courier tracking for India with email alerts";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "ShipTrack — Free courier tracking for India with email alerts",
    template: "%s · ShipTrack",
  },
  description:
    "Track Blue Dart, Delhivery, Amazon Shipping, ST Courier, TPC, Franch Express, AKR Express, Shree Maruti, DTDC, India Post and Shiprocket shipments for free. Paste a tracking or AWB number to see live status and scan history, or sign up for instant email alerts when your parcel moves. Open source, no ads, no signup required to track.",
  keywords: [
    "courier tracking India",
    "AWB tracking India",
    "track parcel India",
    "shipment tracking",
    "Blue Dart tracking",
    "Bluedart tracking",
    "Delhivery tracking",
    "Amazon Shipping tracking",
    "ST Courier tracking",
    "Professional Couriers tracking",
    "TPC tracking",
    "Franch Express tracking",
    "AKR Express tracking",
    "AKR LR tracking",
    "Shree Maruti Courier tracking",
    "DTDC tracking",
    "DTDC courier tracking",
    "India Post tracking",
    "Speed Post tracking",
    "Shiprocket tracking",
    "courier email alerts",
    "open source courier tracker",
    "ShipTrack",
  ],
  applicationName: SITE_NAME,
  authors: [{ name: "Aswin", url: "https://github.com/Aswincloud" }],
  creator: "Aswin",
  publisher: "Aswin",
  category: "Logistics",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    url: SITE_URL,
    siteName: SITE_NAME,
    title: TITLE,
    description:
      "Track Blue Dart, Delhivery, Amazon Shipping, ST Courier, TPC, DTDC, India Post and Shiprocket shipments for free. Live status, full scan history, optional email alerts. Open source.",
    locale: "en_IN",
    // og:image comes from src/app/opengraph-image.png (1200×630) via the file
    // convention — an SVG here is refused by WhatsApp, Slack and X.
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description:
      "Track Blue Dart, Delhivery, Amazon Shipping, ST Courier, TPC, DTDC, India Post and Shiprocket shipments for free. Live status, full scan history, optional email alerts.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-snippet": -1,
      "max-image-preview": "large",
      "max-video-preview": -1,
    },
  },
};

// Browser chrome (mobile address bar, PWA title bar) follows the page theme.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f8fafc" },
    { media: "(prefers-color-scheme: dark)", color: "#0b1020" },
  ],
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const env = await getEnvAsync();
  const signedIn = env?.DB && env?.TOKEN_SECRET
    ? !!(await readSessionFromCookies(env.TOKEN_SECRET))
    : false;

  return (
    <html lang="en" className={inter.variable}>
      <body>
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
        {children}

        <Script id="chatwoot-settings" strategy="afterInteractive">
          {`window.chatwootSettings = { position: "right", type: "standard", launcherTitle: "Chat with us" };`}
        </Script>
        <Script
          id="chatwoot-sdk"
          strategy="afterInteractive"
          src={`${CHATWOOT_BASE_URL}/packs/js/sdk.js`}
        />
        <Script id="chatwoot-init" strategy="afterInteractive">
          {`
            // Give up after ~30s: with the SDK blocked (ad blocker, offline)
            // this used to wake the page ten times a second for as long as
            // the tab stayed open.
            (function init(tries) {
              if (!window.chatwootSDK) { if (tries < 300) setTimeout(init, 100, tries + 1); return; }
              window.chatwootSDK.run({ websiteToken: "${CHATWOOT_WEBSITE_TOKEN}", baseUrl: "${CHATWOOT_BASE_URL}" });
            })(0);
          `}
        </Script>
      </body>
    </html>
  );
}
