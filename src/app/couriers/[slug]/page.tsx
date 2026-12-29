import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { COURIER_GUIDES, guideBySlug, type CourierGuide } from "@/carriers/guides";
import { PolicyLayout, h2Style, pStyle } from "@/app/components/PolicyLayout";
import { buttonStyle, cardStyle, inputStyle } from "@/app/styles";

type Props = { params: Promise<{ slug: string }> };

const SITE_URL = "https://shiptrack.aswincloud.com";

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const g = guideBySlug((await params).slug);
  if (!g) return { title: "Not found", robots: { index: false } };
  const title = `${g.name} tracking with free alerts`;
  const description = `Track your ${g.name} parcel by ${g.number.what}, see what each status means, and get an email when it moves. Free, no account needed.`;
  return {
    title,
    description,
    alternates: { canonical: `/couriers/${g.slug}` },
    // Both set here: the root layout has its own, which would otherwise make a
    // shared courier page look like the home page.
    openGraph: { type: "website", title, description, url: `/couriers/${g.slug}`, images: ["/opengraph-image.png"] },
    twitter: { card: "summary_large_image", title, description, images: ["/opengraph-image.png"] },
  };
}

// Questions shown on the page and repeated, word for word, as FAQ data.
function questions(g: CourierGuide): { q: string; a: string }[] {
  return [
    { q: `What does the ${g.number.what} look like?`, a: `${g.number.looksLike[0].toUpperCase()}${g.number.looksLike.slice(1)}. For example: ${g.number.example}.` },
    {
      q: `Can I get ${g.name} alerts without an account?`,
      a: "Yes. Track the parcel, then leave your email under the result. We send you a link to confirm, and after that an email each time the parcel moves.",
    },
    {
      q: `Is ShipTrack part of ${g.name}?`,
      a: `No. ShipTrack is an independent, open-source tracker and isn't connected to ${g.name}. To change a delivery, make a claim or complain, contact ${g.name} directly.`,
    },
  ];
}

export default async function CourierPage({ params }: Props) {
  const g = guideBySlug((await params).slug);
  if (!g) notFound();
  const qa = questions(g);
  const jsonLd = {
    "@context": "https://schema.org",
    "@graph": [
      { "@type": "FAQPage", mainEntity: qa.map((x) => ({ "@type": "Question", name: x.q, acceptedAnswer: { "@type": "Answer", text: x.a } })) },
      {
        "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: "ShipTrack", item: SITE_URL },
          { "@type": "ListItem", position: 2, name: "Couriers", item: `${SITE_URL}/couriers` },
          { "@type": "ListItem", position: 3, name: `${g.name} tracking`, item: `${SITE_URL}/couriers/${g.slug}` },
        ],
      },
    ],
  };

  return (
    <PolicyLayout title={`${g.name} tracking`} subtitle={g.intro}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      {/* A plain GET form to the home page, which runs the lookup from its
          query string. It needs no script here, so it works the moment the page
          shows; the home page itself does need JavaScript. */}
      <form action="/" method="get" style={{ ...cardStyle, display: "flex", gap: 10, flexWrap: "wrap" }}>
        <input type="hidden" name="carrier" value={g.id} />
        <input
          name="tracking"
          required
          maxLength={40}
          autoComplete="off"
          placeholder={`${g.name} ${g.number.what}`}
          aria-label={`${g.name} ${g.number.what}`}
          style={{ ...inputStyle, flex: "3 1 220px", minWidth: 0, fontSize: 16 }}
        />
        <button type="submit" style={{ ...buttonStyle, flex: "1 0 110px" }}>
          Track
        </button>
      </form>

      <h2 style={h2Style}>What the statuses mean</h2>
      <dl style={{ margin: 0 }}>
        {g.statuses.map(([wording, meaning]) => (
          <div key={wording} style={{ padding: "10px 0", borderBottom: "1px solid var(--border)" }}>
            <dt style={{ fontWeight: 600, color: "var(--fg)" }}>{wording}</dt>
            <dd style={{ margin: 0 }}>{meaning}</dd>
          </div>
        ))}
      </dl>

      <h2 style={h2Style}>Good to know</h2>
      <ul style={{ margin: 0, paddingLeft: 20 }}>
        {g.goodToKnow.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>

      {qa.map((x) => (
        <section key={x.q}>
          <h2 style={h2Style}>{x.q}</h2>
          <p style={pStyle}>{x.a}</p>
        </section>
      ))}

      <h2 style={h2Style}>Other couriers</h2>
      <p style={pStyle}>
        {COURIER_GUIDES.filter((o) => o.id !== g.id).map((o, i) => (
          <span key={o.id}>
            {i > 0 && " · "}
            <Link href={`/couriers/${o.slug}`}>{o.name}</Link>
          </span>
        ))}
      </p>
      <p style={pStyle}>
        Not sure who is delivering it? <Link href="/">Paste the number on the home page</Link> and ShipTrack works out the courier.
      </p>
    </PolicyLayout>
  );
}
