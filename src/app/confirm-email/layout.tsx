import type { Metadata } from "next";

// A one-off link from an email: it had no layout, so it inherited the home
// page's title, canonical URL and "index me".
export const metadata: Metadata = {
  title: "Confirm email change",
  description: "Confirm the new email address for your ShipTrack account.",
  alternates: { canonical: "/confirm-email" },
  robots: { index: false, follow: false },
};

export default function Layout({ children }: { children: React.ReactNode }) {
  return children;
}
