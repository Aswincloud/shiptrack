import type { Metadata, Viewport } from "next";
import Link from "next/link";
import Script from "next/script";
import { Anek_Latin, Inter } from "next/font/google";
import { getEnvAsync } from "@/lib/env";
import { readSessionFromCookies } from "@/lib/auth";
import { couriersDown } from "@/lib/courier-health";
import { readLook } from "@/lib/look";
import { ClassicHeader } from "./classic/ClassicHeader";
import { CourierNotice } from "./components/CourierNotice";
import { LookSwitch } from "./components/LookSwitch";
import { SupportLink } from "./components/SupportLink";
import "./globals.css";
import "./classic/classic.css";

const CHATWOOT_BASE_URL = "https://support.aswincloud.com";
const CHATWOOT_WEBSITE_TOKEN = "ZusuzaWiv6NVzZB6hHLa7WmF";

export const dynamic = "force-dynamic";

// By Ek Type, an Indian foundry. The width axis is what gives the headlines
// their sign-painted breadth (font-stretch in globals.css).
const anek = Anek_Latin({
  subsets: ["latin"],
  axes: ["wdth"],
  variable: "--font-face",
  display: "swap",
});

// Only the old look uses it (lib/look.ts), so nobody else downloads it.
const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap", preload: false });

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

// Browser chrome (mobile address bar, PWA title bar) continues the band.
export async function generateViewport(): Promise<Viewport> {
  const [light, dark] = (await readLook()) === "classic" ? ["#f8fafc", "#0b1020"] : ["#ffc531", "#f2b521"];
  return {
    themeColor: [
      { media: "(prefers-color-scheme: light)", color: light },
      { media: "(prefers-color-scheme: dark)", color: dark },
    ],
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const env = await getEnvAsync();
  const [signedIn, down] = await Promise.all([
    env?.DB && env?.TOKEN_SECRET ? readSessionFromCookies(env.TOKEN_SECRET).then((s) => !!s) : false,
    couriersDown(env?.DB),
  ]);

  const look = await readLook();

  return (
    <html lang="en" className={`${anek.variable} ${inter.variable}`} data-look={look}>
      <body>
        <CourierNotice initial={down} />
        {look === "classic" ? (
          <ClassicHeader signedIn={signedIn} />
        ) : (
          <header className="site-header">
            <div className="wrap">
              <Link href="/" className="brand">
                {/* A parcel with a strip of tape. */}
                <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden>
                  <rect x="1" y="1" width="24" height="24" rx="4" fill="currentColor" />
                  <rect x="10" y="1" width="6" height="24" fill="var(--band)" />
                </svg>
                ShipTrack
              </Link>
              <nav aria-label="Main">
                <span className="wide-only">
                  <LookSwitch look={look} />
                </span>
                {signedIn ? (
                  <>
                    <Link href="/dashboard">My parcels</Link>
                    <Link href="/settings" aria-label="Settings">
                      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <circle cx="12" cy="12" r="3" />
                        <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                      </svg>
                    </Link>
                    <form action="/api/auth/logout" method="POST" style={{ display: "inline" }}>
                      <button type="submit">Sign out</button>
                    </form>
                  </>
                ) : (
                  <>
                    <Link href="/couriers">Couriers</Link>
                    <Link href="/login">Sign in</Link>
                  </>
                )}
              </nav>
            </div>
          </header>
        )}
        {children}
        <footer className="wrap site-footer">
          <Link href="/couriers">Couriers</Link>
          <Link href="/faq">FAQ</Link>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <a href="https://github.com/Aswincloud/shiptrack">Source code</a>
          <span>
            Free and open source, made by <a href="mailto:aswin@aswincloud.com">Aswin</a>
          </span>
          <LookSwitch look={look} />
          <SupportLink />
        </footer>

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
