import type { Metadata } from "next";
import Link from "next/link";
import { readLook } from "@/lib/look";
import { PolicyLayout, pStyle } from "./components/PolicyLayout";

export const metadata: Metadata = { title: "Page not found", robots: { index: false } };

// Any address the site doesn't have: a mistyped link, a courier page that was
// renamed, a guess. Without this file Next shows its own bare black-on-white
// "404", which ignores the site's look and its dark theme, and offers no way on.
export default async function NotFound() {
  if ((await readLook()) === "classic") {
    return (
      <PolicyLayout title="Page not found" subtitle="There is nothing at this address.">
        <p style={pStyle}>
          The link may be mistyped or out of date. <Link href="/">Track a parcel</Link> or see the{" "}
          <Link href="/couriers">couriers we know</Link>.
        </p>
      </PolicyLayout>
    );
  }
  return (
    <main>
      <section className="band" data-tone="waiting">
        <div className="wrap answer">
          <h1>Nothing at this address</h1>
          <p>The link may be mistyped or out of date. Your parcel isn’t lost, only this page.</p>
        </div>
      </section>
      <div className="wrap under single">
        <p style={{ margin: 0, fontSize: 18 }}>
          <Link href="/">Look up a parcel</Link>, or see the <Link href="/couriers">couriers we know</Link>.
        </p>
      </div>
    </main>
  );
}
