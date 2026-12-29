import { formatEta, formatEventTime } from "./dates";
import { displayStatus } from "./status";
import { carrierName } from "../carriers/names";
export interface EmailEnv {
  RESEND_API_KEY: string;
  RESEND_FROM: string;
  APP_URL: string;
}

export interface SendArgs {
  to: string;
  subject: string;
  html: string;
  text?: string;
  // The message's own "stop these alerts" URL. When set, it is also sent as
  // List-Unsubscribe headers, so Gmail, Apple Mail and others show their own
  // unsubscribe button next to the sender — people reach for that (or for
  // "report spam") far sooner than for a footer link.
  unsubscribeUrl?: string;
}

/**
 * RFC 2369 / RFC 8058 headers for a one-click unsubscribe. The mail client
 * POSTs "List-Unsubscribe=One-Click" to the URL, which is why
 * /api/watches/unsubscribe acts on POST and only shows a button on GET.
 * Returns undefined for anything but an https URL: one-click requires HTTPS,
 * and a value with a stray ">" or line break must never reach a mail header.
 */
export function listUnsubscribeHeaders(url: string | undefined): Record<string, string> | undefined {
  if (!url || !url.startsWith("https://")) return undefined;
  for (const ch of url) {
    const code = ch.charCodeAt(0);
    if (code <= 0x20 || code >= 0x7f || ch === "<" || ch === ">" || ch === ",") return undefined;
  }
  return {
    "List-Unsubscribe": `<${url}>`,
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
}

/** The mail provider refused a message. `status` is its HTTP status. */
export class EmailSendError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "EmailSendError";
  }
}

export async function sendEmail(env: EmailEnv, args: SendArgs): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: args.to,
      subject: args.subject,
      html: args.html,
      text: args.text,
      headers: listUnsubscribeHeaders(args.unsubscribeUrl),
    }),
    // A mail provider that accepts the connection and goes quiet would
    // otherwise hold the request (or the poller's run) open indefinitely.
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new EmailSendError(`Resend send failed: ${res.status} ${body}`, res.status);
  }
}

const APP_URL = "https://shiptrack.aswincloud.com";

// ---------------------------------------------------------------------------
// Email shell — table-based, inline-styled layout that renders consistently
// across Gmail, Apple Mail, Outlook, etc. Email clients don't support flexbox,
// CSS variables, or most modern CSS, so everything here is deliberately old.
// ---------------------------------------------------------------------------

interface ShellOptions {
  preheader?: string; // hidden inbox-preview text
  heading: string;
  accent?: string; // hex for the heading accent bar
  bodyHtml: string; // inner content (already escaped where needed)
}

function shell(opts: ShellOptions): string {
  const accent = opts.accent ?? "#6366f1";
  const preheader = opts.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;height:0;width:0;">${escapeHtml(
        opts.preheader,
      )}</div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escapeHtml(opts.heading)}</title>
</head>
<body style="margin:0;padding:0;background:#eef1f6;-webkit-font-smoothing:antialiased;">
${preheader}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eef1f6;padding:32px 12px;">
  <tr>
    <td align="center">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:100%;">

        <!-- Brand header -->
        <tr>
          <td style="padding:0 4px 20px;">
            <table role="presentation" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">
                  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
                    <td width="36" height="36" align="center" valign="middle"
                        style="width:36px;height:36px;background:${accent};background-image:linear-gradient(135deg,#6366f1,#8b5cf6);border-radius:9px;color:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:19px;font-weight:700;text-align:center;">S</td>
                    <td style="padding-left:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:18px;font-weight:700;color:#0f172a;letter-spacing:-0.02em;">ShipTrack</td>
                  </tr></table>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Card -->
        <tr>
          <td style="background:#ffffff;border:1px solid #e2e8f0;border-radius:16px;overflow:hidden;">
            <!-- accent bar -->
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              <tr><td height="4" style="height:4px;background:${accent};background-image:linear-gradient(90deg,#6366f1,#8b5cf6,#ec4899);font-size:0;line-height:0;">&nbsp;</td></tr>
            </table>
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="padding:32px 36px 36px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#334155;font-size:15px;line-height:1.6;">
                  <h1 style="margin:0 0 18px;font-size:22px;line-height:1.3;font-weight:700;color:#0f172a;letter-spacing:-0.02em;">${escapeHtml(
                    opts.heading,
                  )}</h1>
                  ${opts.bodyHtml}
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:24px 8px 8px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:12px;line-height:1.6;color:#94a3b8;text-align:center;">
            <a href="${APP_URL}" style="color:#94a3b8;text-decoration:none;">ShipTrack</a> — free, open-source shipment tracking.<br>
            <a href="${APP_URL}/faq" style="color:#94a3b8;text-decoration:underline;">FAQ</a> &nbsp;·&nbsp;
            <a href="${APP_URL}/privacy" style="color:#94a3b8;text-decoration:underline;">Privacy</a> &nbsp;·&nbsp;
            <a href="https://github.com/Aswincloud/shiptrack" style="color:#94a3b8;text-decoration:underline;">GitHub</a>
          </td>
        </tr>

      </table>
    </td>
  </tr>
</table>
</body>
</html>`;
}

// Pill colors mirror the web app's semantic palette.
function statusColors(status: string): { bg: string; fg: string } {
  const s = status.toLowerCase();
  if (s.includes("deliver") && !s.includes("undeliver") && !s.includes("out")) return { bg: "#ecfdf5", fg: "#059669" };
  if (s.includes("out for")) return { bg: "#f0f9ff", fg: "#0284c7" };
  if (s.includes("return") || s.includes("exception") || s.includes("undeliver") || s.includes("cancel"))
    return { bg: "#fff1f2", fg: "#e11d48" };
  if (s.includes("transit") || s.includes("picked") || s.includes("pickup")) return { bg: "#fffbeb", fg: "#d97706" };
  return { bg: "#f1f5f9", fg: "#475569" };
}

// Colour from the status enum, text from the display label. Never pass the
// label to statusColors: it matches substrings, so "Awaiting pickup" would
// turn amber and "Delivery rescheduled" green.
function statusPill(status: string, label: string = displayStatus(status)): string {
  const { bg, fg } = statusColors(status);
  return `<span style="display:inline-block;background:${bg};color:${fg};font-size:13px;font-weight:600;padding:5px 12px;border-radius:999px;">${escapeHtml(
    label,
  )}</span>`;
}

function button(href: string, label: string): string {
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0;"><tr>
    <td align="center" bgcolor="#6366f1" style="background:#6366f1;background-image:linear-gradient(135deg,#6366f1,#8b5cf6);border-radius:10px;">
      <a href="${href}" style="display:inline-block;padding:12px 26px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;">${escapeHtml(
        label,
      )}</a>
    </td>
  </tr></table>`;
}

// A compact shipment "info card" used in alert + watch-created emails.
function shipmentCard(args: {
  carrier: string;
  trackingNumber: string;
  label?: string | null;
  estimatedDelivery?: string | null;
}): string {
  const labelRow = args.label
    ? `<tr><td style="padding:2px 0;color:#94a3b8;font-size:13px;">Label</td><td style="padding:2px 0;color:#0f172a;font-size:13px;font-weight:600;text-align:right;">${escapeHtml(
        args.label,
      )}</td></tr>`
    : "";
  const etaText = formatEta(args.estimatedDelivery);
  const etaRow = etaText
    ? `<tr><td style="padding:2px 0;color:#94a3b8;font-size:13px;">Expected delivery</td><td style="padding:2px 0;color:#0f172a;font-size:13px;font-weight:600;text-align:right;">${escapeHtml(
        etaText,
      )}</td></tr>`
    : "";
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;margin:4px 0 8px;">
    <tr><td style="padding:14px 18px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td style="padding:2px 0;color:#94a3b8;font-size:13px;">Carrier</td><td style="padding:2px 0;color:#0f172a;font-size:13px;font-weight:600;text-align:right;">${escapeHtml(
          carrierName(args.carrier),
        )}</td></tr>
        <tr><td style="padding:2px 0;color:#94a3b8;font-size:13px;">Tracking #</td><td style="padding:2px 0;color:#0f172a;font-size:13px;font-weight:600;text-align:right;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;">${escapeHtml(
          args.trackingNumber,
        )}</td></tr>
        ${labelRow}
        ${etaRow}
      </table>
    </td></tr>
  </table>`;
}

// ---------------------------------------------------------------------------
// Templates
// ---------------------------------------------------------------------------

export function confirmEmail(args: {
  appUrl: string;
  confirmUrl: string;
  carrier: string;
  trackingNumber: string;
  label?: string | null;
}): { subject: string; html: string; text: string } {
  // This goes to an address that hasn't agreed to anything yet, possibly not
  // the requester's. So it carries nothing the requester can phrase: a fixed
  // subject, no label, and only a tracking number that already passed its
  // carrier's format check.
  const subject = "Confirm your ShipTrack shipment alert";
  const html = shell({
    preheader: "Confirm to start receiving status alerts for this shipment.",
    heading: "Confirm your alert",
    bodyHtml: `
      <p style="margin:0 0 16px;">You'll get an email whenever the status of this shipment changes.</p>
      ${shipmentCard({ carrier: args.carrier, trackingNumber: args.trackingNumber, label: null })}
      ${button(args.confirmUrl, "Confirm alert")}
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px;">Didn't request this? You can safely ignore this email.</p>
    `,
  });
  const text = `Confirm your ShipTrack alert: ${args.confirmUrl}`;
  return { subject, html, text };
}

export function statusChangeEmail(args: {
  carrier: string;
  trackingNumber: string;
  label?: string | null;
  oldStatus: string | null;
  newStatus: string;
  description: string;
  location?: string;
  timestamp?: string;
  estimatedDelivery?: string | null;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string; unsubscribeUrl: string } {
  const ref = args.label ?? args.trackingNumber;
  // The label comes from this scan's wording ("Label created", "Arrived at
  // hub"), so the subject says what the carrier said, not a generic stage.
  const label = displayStatus(args.newStatus, args.description);
  const subject = `${ref}: ${label}`;
  const meta = [formatEventTime(args.timestamp), args.location].filter(Boolean).join(" · ");
  const { fg } = statusColors(args.newStatus);
  // The main button opens this shipment's public tracking page, which needs no
  // account. It used to open the dashboard, a sign-in wall for everyone who
  // asked for alerts as a guest. Both parts are format-checked ids, encoded anyway.
  const trackUrl = `${APP_URL}/track/${encodeURIComponent(args.carrier)}/${encodeURIComponent(args.trackingNumber)}`;

  const html = shell({
    preheader: `${label} — ${args.description}`,
    heading: "Shipment update",
    accent: fg,
    bodyHtml: `
      <p style="margin:0 0 14px;">${statusPill(args.newStatus, label)}${
        args.oldStatus
          ? `<span style="color:#94a3b8;font-size:13px;padding-left:10px;">was ${escapeHtml(displayStatus(args.oldStatus))}</span>`
          : ""
      }</p>
      ${shipmentCard(args)}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:8px 0 4px;">
        <tr><td style="padding:14px 18px;background:#ffffff;border-left:3px solid ${fg};background:#f8fafc;border-radius:8px;">
          <div style="color:#0f172a;font-size:15px;font-weight:600;">${escapeHtml(args.description)}</div>
          ${meta ? `<div style="color:#94a3b8;font-size:13px;margin-top:4px;">${escapeHtml(meta)}</div>` : ""}
        </td></tr>
      </table>
      <p style="margin:22px 0 0;">${button(trackUrl, "View full tracking")}</p>
      <p style="margin:18px 0 0;color:#94a3b8;font-size:12px;">
        <a href="${APP_URL}/dashboard" style="color:#94a3b8;text-decoration:underline;">All your shipments</a>
        &nbsp;·&nbsp;
        <a href="${args.unsubscribeUrl}" style="color:#94a3b8;text-decoration:underline;">Stop alerts for this shipment</a>
      </p>
    `,
  });
  const etaLine = formatEta(args.estimatedDelivery);
  const eta = etaLine ? `\nExpected delivery: ${etaLine}` : "";
  const text = `${label}: ${args.description}${meta ? ` (${meta})` : ""}${eta}\nTrack: ${trackUrl}\nUnsubscribe: ${args.unsubscribeUrl}`;
  return { subject, html, text, unsubscribeUrl: args.unsubscribeUrl };
}

export function otpEmail(args: { code: string; ttlMinutes: number }): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `Your ShipTrack verification code: ${args.code}`;
  const html = shell({
    preheader: `Your verification code is ${args.code}.`,
    heading: "Verify your email",
    bodyHtml: `
      <p style="margin:0 0 18px;">Enter this code to finish signing up for ShipTrack:</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr><td align="center" style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:22px;">
          <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:38px;font-weight:700;letter-spacing:10px;color:#0f172a;">${escapeHtml(
            args.code,
          )}</span>
        </td></tr>
      </table>
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px;">This code expires in ${args.ttlMinutes} minutes. If you didn't try to sign up, you can ignore this email.</p>
    `,
  });
  const text = `Your ShipTrack verification code: ${args.code} (expires in ${args.ttlMinutes} minutes)`;
  return { subject, html, text };
}

export function watchCreatedEmail(args: {
  appUrl: string;
  carrier: string;
  trackingNumber: string;
  label?: string | null;
  currentStatus?: string;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string; unsubscribeUrl: string } {
  const ref = args.label ? `${args.label} (${args.trackingNumber})` : args.trackingNumber;
  const subject = `Now watching ${ref}`;
  const statusLine = args.currentStatus
    ? `<p style="margin:0 0 14px;">Current status: ${statusPill(args.currentStatus)}</p>`
    : "";
  const html = shell({
    preheader: "We'll email you whenever this shipment's status changes.",
    heading: "You're watching this shipment",
    accent: "#059669",
    bodyHtml: `
      <p style="margin:0 0 14px;">Great — we'll email you whenever the status changes.</p>
      ${statusLine}
      ${shipmentCard(args)}
      ${button(`${args.appUrl}/dashboard`, "Open dashboard")}
      <p style="margin:18px 0 0;color:#94a3b8;font-size:12px;">
        Not what you wanted? <a href="${args.unsubscribeUrl}" style="color:#94a3b8;text-decoration:underline;">Stop watching this shipment</a>.
      </p>
    `,
  });
  const text = `Now watching ${carrierName(args.carrier)} ${args.trackingNumber}. We'll email you on status changes. Stop: ${args.unsubscribeUrl}`;
  return { subject, html, text, unsubscribeUrl: args.unsubscribeUrl };
}

// Sent once when the poller gives up on a watch that never produced a scan.
export function watchExpiredEmail(args: {
  appUrl: string;
  carrier: string;
  trackingNumber: string;
  label?: string | null;
  days: number;
}): { subject: string; html: string; text: string } {
  const ref = args.label ? `${args.label} (${args.trackingNumber})` : args.trackingNumber;
  const subject = `Stopped watching ${ref}`;
  const html = shell({
    preheader: `No scans in ${args.days} days, so we stopped checking this shipment.`,
    heading: "We stopped watching this shipment",
    accent: "#d97706",
    bodyHtml: `
      <p style="margin:0 0 14px;">${escapeHtml(carrierName(args.carrier))} hasn't reported a single scan for this shipment in ${args.days} days, so we've stopped checking it. This usually means the tracking number was mistyped or the shipment was never booked.</p>
      ${shipmentCard(args)}
      <p style="margin:0 0 18px;color:#94a3b8;font-size:13px;">If the parcel is real, double-check the number with the sender and add it again from your dashboard.</p>
      ${button(`${args.appUrl}/dashboard`, "Open dashboard")}
    `,
  });
  const text = `We stopped watching ${carrierName(args.carrier)} ${args.trackingNumber}: no scans in ${args.days} days. If the parcel is real, check the number and add it again at ${args.appUrl}/dashboard`;
  return { subject, html, text };
}

/** The poller's daily self-check found something broken, or working again. */
export function selfCheckEmail(args: {
  broken: { title: string; problem: string; days: number }[];
  fixed: string[];
  unchecked: string[];
  waitingEmails: number;
}): { subject: string; html: string; text: string } {
  const { broken, fixed } = args;
  const subject =
    broken.length > 0
      ? `ShipTrack check: ${broken.map((b) => b.title).join(", ")} not working`
      : `ShipTrack check: ${fixed.join(", ")} working again`;
  const age = (days: number) => (days >= 1 ? ` (for ${days} day${days === 1 ? "" : "s"})` : "");
  const notes = [
    fixed.length > 0 && broken.length > 0 ? `Working again: ${fixed.join(", ")}.` : "",
    args.waitingEmails > 0 ? `${args.waitingEmails} alert email${args.waitingEmails === 1 ? " is" : "s are"} waiting to be retried.` : "",
    args.unchecked.length > 0 ? `Not checked, because they have no sample parcel: ${args.unchecked.join(", ")}.` : "",
  ].filter(Boolean);
  const html = shell({
    heading: broken.length > 0 ? "Something stopped working" : "Working again",
    accent: broken.length > 0 ? "#e11d48" : "#059669",
    bodyHtml: `
      ${broken
        .map((b) => `<p style="margin:0 0 14px;"><strong>${escapeHtml(b.title)}</strong>${escapeHtml(age(b.days))}<br>${escapeHtml(b.problem)}</p>`)
        .join("")}
      ${broken.length === 0 ? `<p style="margin:0 0 14px;">${escapeHtml(fixed.join(", "))} passed today's check.</p>` : ""}
      ${notes.map((n) => `<p style="margin:0 0 10px;color:#64748b;font-size:13px;">${escapeHtml(n)}</p>`).join("")}
    `,
  });
  const text = [...broken.map((b) => `${b.title}${age(b.days)}: ${b.problem}`), broken.length === 0 ? `Working again: ${fixed.join(", ")}.` : "", ...notes]
    .filter(Boolean)
    .join("\n\n");
  return { subject, html, text };
}

export function accountDeletedEmail(args: { appUrl: string }): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = "Your ShipTrack account was deleted";
  const html = shell({
    preheader: "Your account and its watches were removed.",
    heading: "Your account was deleted",
    accent: "#e11d48",
    bodyHtml: `
      <p style="margin:0 0 14px;">An administrator removed your ShipTrack account. All watches tied to it have been cancelled and no further alerts will be sent.</p>
      <p style="margin:0 0 18px;color:#94a3b8;font-size:13px;">If you think this was a mistake, you can sign up again any time.</p>
      ${button(args.appUrl, "Back to ShipTrack")}
    `,
  });
  const text = `Your ShipTrack account was deleted by an admin. All watches were cancelled. Sign up again at ${args.appUrl} if needed.`;
  return { subject, html, text };
}

export function newSignupAdminEmail(args: {
  newUserEmail: string;
  appUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = `New ShipTrack signup: ${args.newUserEmail}`;
  const html = shell({
    preheader: `${args.newUserEmail} just signed up.`,
    heading: "New user signed up",
    bodyHtml: `
      <p style="margin:0 0 14px;"><strong style="color:#0f172a;">${escapeHtml(
        args.newUserEmail,
      )}</strong> just started the signup flow.</p>
      <p style="margin:0 0 18px;color:#94a3b8;font-size:13px;">They're unverified until they enter the OTP we sent them.</p>
      ${button(`${args.appUrl}/dashboard`, "Open admin dashboard")}
    `,
  });
  const text = `New ShipTrack signup: ${args.newUserEmail}. Open ${args.appUrl}/dashboard.`;
  return { subject, html, text };
}

export function passwordResetEmail(args: {
  resetUrl: string;
  ttlHours: number;
}): { subject: string; html: string; text: string } {
  const subject = "Reset your ShipTrack password";
  const html = shell({
    preheader: "Use the button below to choose a new password.",
    heading: "Reset your password",
    bodyHtml: `
      <p style="margin:0 0 18px;">Click below to choose a new password for your ShipTrack account.</p>
      ${button(args.resetUrl, "Reset password")}
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px;">This link expires in ${args.ttlHours} hour${
        args.ttlHours === 1 ? "" : "s"
      }. Didn't request this? You can ignore this email — your password won't change.</p>
    `,
  });
  const text = `Reset your ShipTrack password: ${args.resetUrl} (expires in ${args.ttlHours}h)`;
  return { subject, html, text };
}

// Sent to the OLD address once an email change has been confirmed, so the owner
// learns about a change they didn't make (e.g. from a stolen session) and can
// act. The new address is shown so they can tell whether it was them.
export function emailChangedNoticeEmail(args: {
  newEmail: string;
  appUrl: string;
}): { subject: string; html: string; text: string } {
  const subject = "Your ShipTrack email was changed";
  const app = args.appUrl.replace(/\/$/, "");
  const html = shell({
    preheader: "Your ShipTrack login email was just changed.",
    heading: "Your login email was changed",
    accent: "#dc2626",
    bodyHtml: `
      <p style="margin:0 0 14px;">The login email for your ShipTrack account was changed to <strong>${escapeHtml(
        args.newEmail,
      )}</strong>.</p>
      <p style="margin:0 0 14px;">If this was you, there's nothing to do.</p>
      <p style="margin:0;">If it wasn't, reply to this email straight away so we can lock the account and restore your address.</p>
      ${button(`${app}/login`, "Open ShipTrack")}
    `,
  });
  const text = `Your ShipTrack login email was changed to ${args.newEmail}. If this wasn't you, reply to this email straight away.`;
  return { subject, html, text };
}

// Self-service email change: a confirm link sent to the NEW address. Clicking
// it proves the user controls that mailbox, and the change applies. Replaces
// the old admin-approval flow.
export function emailChangeConfirmEmail(args: {
  confirmUrl: string;
  newEmail: string;
  ttlHours: number;
}): { subject: string; html: string; text: string } {
  const subject = "Confirm your new ShipTrack email";
  const html = shell({
    preheader: "Confirm this address to finish changing your ShipTrack email.",
    heading: "Confirm your new email",
    accent: "#059669",
    bodyHtml: `
      <p style="margin:0 0 14px;">Confirm that <strong>${escapeHtml(
        args.newEmail,
      )}</strong> is your new ShipTrack login email.</p>
      ${button(args.confirmUrl, "Confirm new email")}
      <p style="margin:18px 0 0;color:#94a3b8;font-size:13px;">This link expires in ${args.ttlHours} hour${
        args.ttlHours === 1 ? "" : "s"
      }. Didn't request this? You can ignore this email — your address won't change.</p>
    `,
  });
  const text = `Confirm your new ShipTrack email (${args.newEmail}): ${args.confirmUrl} (expires in ${args.ttlHours}h)`;
  return { subject, html, text };
}

// "stcourier" -> "Stcourier"; only for carrier ids without a registry name.
function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
