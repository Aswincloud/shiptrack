import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";
import { confirmWatch, getWatch, type WatchRow } from "@/lib/db";
import { signToken, verifyToken } from "@/lib/tokens";
import { confirmSubject, parseConfirmSubject } from "@/lib/watch-confirm";
import { escapeHtml, htmlPage } from "@/lib/html-page";
import { carrierName } from "@/carriers/names";
import { count } from "@/lib/counts";

export const dynamic = "force-dynamic";

// The link in a "confirm your alert" email.
//
//   GET   shows the shipment and a "Turn on alerts" button. It changes nothing.
//   POST  activates the watch.
//
// The link is the proof that whoever owns the address wants these emails: a
// guest can type anyone's address, and an account can point a watch at someone
// else's. GET used to activate outright, and a link in mail is fetched by more
// than its reader (link scanners, antivirus gateways, previews). At any
// provider that does this, every request "confirmed itself" and a stranger
// started getting alerts they never agreed to. A fetch can't press a button,
// so the opt-in is now the POST. Same shape as the unsubscribe route.
//
// The signed token in the query string is the whole authorisation on both
// methods; no cookie is read.

// How long the button on the page stays usable after the page is opened.
const BUTTON_TTL_SECONDS = 60 * 60;

type Lookup = { watch: WatchRow; email: string; db: D1Database; secret: string } | { response: Response };

async function lookup(req: NextRequest): Promise<Lookup> {
  const token = new URL(req.url).searchParams.get("token");
  if (!token) return { response: htmlPage("Invalid link", "<p>Missing token.</p>", 400) };

  const { env } = getCloudflareContext();
  const e = env as unknown as { DB: D1Database; TOKEN_SECRET: string };
  if (!e.DB || !e.TOKEN_SECRET) return { response: htmlPage("Not configured", "<p>Server not configured.</p>", 503) };

  const subject = await verifyToken(e.TOKEN_SECRET, token, "confirm");
  const parsed = subject ? parseConfirmSubject(subject) : null;
  if (!parsed) return { response: htmlPage("Invalid or expired link", "<p>This link is no longer valid.</p>", 400) };

  const watch = await getWatch(e.DB, parsed.watchId);
  if (!watch) return { response: htmlPage("Not found", "<p>Watch not found.</p>", 404) };
  // The link only confirms the address it was sent to. If the watch has since
  // been pointed elsewhere, this older link mustn't activate it for that address.
  if (watch.email.toLowerCase() !== parsed.email) {
    return {
      response: htmlPage("Invalid or expired link", "<p>This link is no longer valid. Request a new confirmation.</p>", 400),
    };
  }
  return { watch, email: parsed.email, db: e.DB, secret: e.TOKEN_SECRET };
}

const HOME_LINK = `<p><a href="/">Back to ShipTrack</a></p>`;

function shipment(watch: WatchRow): string {
  return `<code>${escapeHtml(watch.tracking_number)}</code> (${escapeHtml(carrierName(watch.carrier))})`;
}

// Anything but 'pending' has nothing to confirm.
function settled(watch: WatchRow): Response | null {
  if (watch.status === "active") {
    return htmlPage("Already active", `<p>Alerts are already on for ${shipment(watch)}.</p>${HOME_LINK}`);
  }
  if (watch.status !== "pending") {
    return htmlPage("Could not confirm", "<p>This watch could not be activated.</p>", 400);
  }
  return null;
}

export async function GET(req: NextRequest) {
  const found = await lookup(req);
  if ("response" in found) return found.response;
  const { watch, secret } = found;

  const done = settled(watch);
  if (done) return done;

  // The button posts a token signed here from the stored row, rather than
  // echoing the one from the request into the page.
  const token = await signToken(secret, confirmSubject(watch.id, watch.email), "confirm", BUTTON_TTL_SECONDS);
  return htmlPage(
    "Turn on alerts for this shipment?",
    `<p>We'll email you whenever the status of ${shipment(watch)} changes. Every email has a link to stop.</p>
     <form method="post" action="/api/watches/confirm?token=${escapeHtml(encodeURIComponent(token))}">
       <button type="submit">Turn on alerts</button>
     </form>
     <p>Didn't ask for this? Just close this page and nothing will be sent.</p>`,
  );
}

export async function POST(req: NextRequest) {
  const found = await lookup(req);
  if ("response" in found) return found.response;
  const { watch, email, db } = found;

  const done = settled(watch);
  if (done) return done;

  const ok = await confirmWatch(db, watch.id, email);
  if (!ok) return htmlPage("Could not confirm", "<p>This watch could not be activated.</p>", 400);

  await count(db, "alert_on", watch.carrier);
  return htmlPage("Alerts enabled", `<p>You'll get an email when the status of ${shipment(watch)} changes.</p>${HOME_LINK}`);
}
