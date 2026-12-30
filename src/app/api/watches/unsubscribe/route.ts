import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { cancelWatch, getWatch, type WatchRow } from "@/lib/db";
import { signToken, verifyToken } from "@/lib/tokens";
import { escapeHtml, htmlPage } from "@/lib/html-page";
import { carrierName } from "@/carriers/names";

export const dynamic = "force-dynamic";

// The "stop alerts" link in every alert email.
//
//   GET   shows the shipment and a "Stop alerts" button. It changes nothing.
//   POST  cancels the watch.
//
// GET used to cancel outright. Links in mail get fetched by things that aren't
// the reader: corporate link scanners, antivirus gateways, a mail app building
// a preview. Each such fetch silently ended the alerts the person had asked
// for, and they'd only notice when a parcel arrived unannounced. A GET must be
// safe to repeat, so the change itself now needs a POST: the button on this
// page, or a mail client's own unsubscribe button, which POSTs to this same
// URL (RFC 8058 one-click; see the List-Unsubscribe headers in lib/email.ts).
//
// The signed token in the query string is the whole authorisation on both
// methods. No cookie is read, so there is nothing for a cross-site POST to ride.

type Lookup = { watch: WatchRow; db: D1Database; secret: string } | { response: Response };

async function lookup(req: NextRequest): Promise<Lookup> {
  const token = new URL(req.url).searchParams.get("token");
  if (!token) return { response: htmlPage("Invalid link", "<p>Missing token.</p>", 400) };

  const { env } = getCloudflareContext();
  const e = env as unknown as { DB: D1Database; TOKEN_SECRET: string };
  if (!e.DB || !e.TOKEN_SECRET) return { response: htmlPage("Not configured", "<p>Server not configured.</p>", 503) };

  const watchId = await verifyToken(e.TOKEN_SECRET, token, "unsubscribe");
  if (!watchId) return { response: htmlPage("Invalid link", "<p>This link is no longer valid.</p>", 400) };

  const watch = await getWatch(e.DB, watchId);
  if (!watch) {
    // Delivered watches are purged in time (lib/retention.ts); an old email's link
    // then points at nothing, which for the reader means the same as "stopped".
    return { response: htmlPage("Alerts already stopped", "<p>There are no alerts left to stop for this shipment.</p>", 404) };
  }
  return { watch, db: e.DB, secret: e.TOKEN_SECRET };
}

const HOME_LINK = `<p><a href="/">Back to ShipTrack</a></p>`;

function shipment(watch: WatchRow): string {
  return `<code>${escapeHtml(watch.tracking_number)}</code> (${escapeHtml(carrierName(watch.carrier))})`;
}

// A watch that is already over has nothing to cancel. In particular a
// delivered one stays 'completed': flipping it to 'cancelled' would relabel it
// on the owner's dashboard and take it out of the purge that tidies it away.
function alreadyOver(watch: WatchRow): Response | null {
  if (watch.status === "cancelled") {
    return htmlPage("Alerts already stopped", `<p>You won't receive further alerts for ${shipment(watch)}.</p>${HOME_LINK}`);
  }
  if (watch.status === "completed") {
    return htmlPage(
      "Nothing left to stop",
      `<p>${shipment(watch)} has reached its final status, so there are no more alerts to send.</p>${HOME_LINK}`,
    );
  }
  return null;
}

export async function GET(req: NextRequest) {
  const found = await lookup(req);
  if ("response" in found) return found.response;
  const { watch, secret } = found;

  const over = alreadyOver(watch);
  if (over) return over;

  // The button posts back a token signed here for the stored watch id, rather
  // than echoing the one from the request into the page.
  const token = await signToken(secret, watch.id, "unsubscribe");

  return htmlPage(
    "Stop alerts for this shipment?",
    `<p>You'll no longer be told when ${shipment(watch)} moves.</p>
     <form method="post" action="/api/watches/unsubscribe?token=${escapeHtml(encodeURIComponent(token))}">
       <button type="submit">Stop alerts</button>
     </form>
     <p><a href="/">Keep my alerts</a></p>`,
  );
}

export async function POST(req: NextRequest) {
  const found = await lookup(req);
  if ("response" in found) return found.response;
  const { watch, db } = found;

  const over = alreadyOver(watch);
  if (over) return over;

  await cancelWatch(db, watch.id);
  return htmlPage("Alerts stopped", `<p>You won't receive further alerts for ${shipment(watch)}.</p>${HOME_LINK}`);
}
