import type { Metadata } from "next";
import Link from "next/link";
import { PolicyLayout, h2Style, pStyle } from "../components/PolicyLayout";
import { ACCOUNT_KEEP_DAYS, GUEST_KEEP_DAYS } from "@/lib/retention";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description:
    "What data ShipTrack stores, what we don't store, where it lives, and how to delete your account.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <PolicyLayout title="Privacy Policy" subtitle="Last updated: 30 December 2026">
      <p style={pStyle}>
        ShipTrack is a free, open-source shipment tracking tool. This policy
        explains what we collect and why. Source code:{" "}
        <a href="https://github.com/Aswincloud/shiptrack">github.com/Aswincloud/shiptrack</a>.
      </p>

      <h2 style={h2Style}>What we store</h2>
      <ul>
        <li><strong>Account:</strong> your email address, a salted PBKDF2 hash of your password, and the timestamp when you signed up.</li>
        <li><strong>Watches:</strong> the tracking numbers you register, an optional label, the carrier, the email address you want notified, and the polling interval you chose.</li>
        <li><strong>Event history:</strong> a record of carrier scan events for each watch so we can detect changes.</li>
        <li><strong>Daily totals:</strong> how many lookups and alerts each courier had that day. These are plain counts with nothing about who made them or which parcel they were for.</li>
        <li><strong>OTP codes:</strong> a hash of the one-time signup code is held until you verify (max 10 minutes), then deleted.</li>
      </ul>

      <h2 style={h2Style}>What we don&apos;t store</h2>
      <ul>
        <li>No payment information — the service is free.</li>
        <li>No third-party analytics, tracking pixels, or advertising cookies.</li>
        <li>No IP-address logging beyond Cloudflare&apos;s standard request logs (which we don&apos;t aggregate or analyse).</li>
        <li>No list of who looked up which parcel. The recent lookups on the home page are kept in your own browser, and you can clear them there.</li>
        <li>We never see or store your raw password — only the PBKDF2 hash.</li>
      </ul>

      <h2 style={h2Style}>Where it lives</h2>
      <p style={pStyle}>
        Data is stored in Cloudflare D1 (managed SQLite) in the Asia-Pacific
        region. Emails are sent through Resend. Tracking lookups are made
        directly to each carrier&apos;s public tracking page or API.
      </p>

      <h2 style={h2Style}>Who can see it</h2>
      <p style={pStyle}>
        Only you can see your own watches in the dashboard. The site operator
        (admin) can see the list of registered users, their email, and watch
        counts — used to support users and prevent abuse. Admins do not see
        your password.
      </p>

      <h2 style={h2Style}>How long we keep it</h2>
      <ul>
        <li><strong>Parcels on your account:</strong> {ACCOUNT_KEEP_DAYS} days after they are delivered or returned, so you can look back at them. Then the parcel and its scan history are deleted.</li>
        <li><strong>Alerts asked for without an account:</strong> {GUEST_KEEP_DAYS} days after the parcel is delivered or returned, then deleted the same way.</li>
        <li><strong>Alerts stopped before delivery:</strong> we no longer check the parcel, but the record stays. One on your account goes when the account is deleted; one asked for without an account goes when you ask us to remove it.</li>
      </ul>

      <h2 style={h2Style}>Deletion</h2>
      <p style={pStyle}>
        Cancel any watch from the dashboard or via the unsubscribe link in
        any alert email. To delete your account entirely, email{" "}
        <a href="mailto:aswin@aswincloud.com">aswin@aswincloud.com</a>. All
        your watches and event history are removed when the account is deleted.
      </p>

      <h2 style={h2Style}>Contact</h2>
      <p style={pStyle}>
        Questions? <a href="mailto:aswin@aswincloud.com">aswin@aswincloud.com</a>.
      </p>

      <p style={{ ...pStyle, marginTop: 32, color: "var(--muted)", fontSize: 13 }}>
        <Link href="/">← Back to ShipTrack</Link>
      </p>
    </PolicyLayout>
  );
}
