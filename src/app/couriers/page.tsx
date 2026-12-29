import type { Metadata } from "next";
import Link from "next/link";
import { COURIER_GUIDES } from "@/carriers/guides";
import { PolicyLayout, pStyle } from "@/app/components/PolicyLayout";
import { cardStyle } from "@/app/styles";

const title = "Courier tracking in India";
const description =
  "Track parcels from ST Courier, The Professional Couriers, Delhivery, Blue Dart, Ekart and more, see what each status means, and get free alerts.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/couriers" },
  openGraph: { type: "website", title, description, url: "/couriers", images: ["/opengraph-image.png"] },
  twitter: { card: "summary_large_image", title, description, images: ["/opengraph-image.png"] },
};

export default function CouriersPage() {
  return (
    <PolicyLayout title="Couriers" subtitle="How to track each courier, and what its statuses mean.">
      <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "grid", gap: 12 }}>
        {COURIER_GUIDES.map((g) => (
          <li key={g.id} style={{ ...cardStyle, padding: "16px 20px" }}>
            <Link href={`/couriers/${g.slug}`} style={{ fontWeight: 600 }}>
              {g.name} tracking
            </Link>
            <div style={{ fontSize: 14 }}>
              Uses the {g.number.what}: {g.number.looksLike}.
            </div>
          </li>
        ))}
      </ul>
      <p style={{ ...pStyle, marginTop: 24, color: "var(--muted-on-bg)" }}>
        DTDC and India Post can be tracked from the <Link href="/">home page</Link>.
      </p>
    </PolicyLayout>
  );
}
