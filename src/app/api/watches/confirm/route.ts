import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { confirmWatch, getWatch } from "@/lib/db";
import { verifyToken } from "@/lib/tokens";
import { parseConfirmSubject } from "@/lib/watch-confirm";
import { escapeHtml, htmlPage } from "@/lib/html-page";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = new URL(req.url).searchParams.get("token");
  if (!token) return htmlPage("Invalid link", "<p>Missing token.</p>", 400);

  const { env } = getCloudflareContext();
  const e = env as unknown as {
    DB: import("@cloudflare/workers-types").D1Database;
    TOKEN_SECRET: string;
  };
  if (!e.DB || !e.TOKEN_SECRET) return htmlPage("Not configured", "<p>Server not configured.</p>", 503);

  const subject = await verifyToken(e.TOKEN_SECRET, token, "confirm");
  const parsed = subject ? parseConfirmSubject(subject) : null;
  if (!parsed) return htmlPage("Invalid or expired link", "<p>This link is no longer valid.</p>", 400);
  const { watchId } = parsed;

  const watch = await getWatch(e.DB, watchId);
  if (!watch) return htmlPage("Not found", "<p>Watch not found.</p>", 404);
  // The link only confirms the address it was sent to. If the watch has since
  // been pointed elsewhere, this older link mustn't activate it for that address.
  if (watch.email.toLowerCase() !== parsed.email) {
    return htmlPage("Invalid or expired link", "<p>This link is no longer valid. Request a new confirmation.</p>", 400);
  }

  if (watch.status === "active") {
    return htmlPage(
      "Already active",
      `<p>Alerts already enabled for <code>${escapeHtml(watch.tracking_number)}</code>.</p>
       <p><a href="/">Back to ShipTrack</a></p>`,
    );
  }

  const ok = await confirmWatch(e.DB, watchId, parsed.email);
  if (!ok) return htmlPage("Could not confirm", "<p>This watch could not be activated.</p>", 400);

  return htmlPage(
    "Alerts enabled",
    `<p>You'll get an email when the status of <code>${escapeHtml(watch.tracking_number)}</code> changes.</p>
     <p><a href="/">Back to ShipTrack</a></p>`,
  );
}
