import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import {
  cancelWatchForUser,
  confirmWatch,
  CONFIRM_TTL_SECONDS,
  getUserById,
  getWatch,
  getWatchForUser,
  setWatchPendingForUser,
  updateWatchForUser,
  MIN_POLL_INTERVAL_SECONDS,
  MAX_POLL_INTERVAL_SECONDS,
} from "@/lib/db";
import { readCaller } from "@/lib/auth";
import { signToken } from "@/lib/tokens";
import { sendEmail, confirmEmail } from "@/lib/email";
import { formatPhoneForDisplay } from "@/lib/whatsapp";
import { publicWatch } from "@/lib/watch-view";
import { confirmSubject } from "@/lib/watch-confirm";
import { takeWatchConfirmation, WATCH_CONFIRM_LIMITED } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

// Minimal state of one watch, so the "not found yet" form can watch its guest
// WhatsApp request flip to active after the visitor sends the code. A guest
// watch is readable by anyone holding its id — a random UUID the requester
// was just handed — and reveals only status and the linked number's display
// form. An owned watch requires its owner's session.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const { id } = await ctx.params;
  const w = await getWatch(env.DB, id);
  if (!w) return NextResponse.json({ error: "not_found" }, { status: 404 });
  if (w.user_id) {
    const caller = await readCaller(env.TOKEN_SECRET, env.DB, req);
    if (caller === "invalid") return NextResponse.json({ error: "invalid_api_key" }, { status: 401 });
    if (!caller || caller.userId !== w.user_id) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    return NextResponse.json({
      ...publicWatch(w),
      channel: w.phone || !w.email ? "whatsapp" : "email",
      phoneDisplay: w.phone ? formatPhoneForDisplay(w.phone) : null,
    });
  }
  return NextResponse.json({
    status: w.status,
    channel: w.phone || !w.email ? "whatsapp" : "email",
    phoneDisplay: w.phone ? formatPhoneForDisplay(w.phone) : null,
  });
}


const PatchBody = z.object({
  label: z.string().max(80).nullable().optional(),
  email: z.string().email().max(254).optional(),
  pollIntervalSeconds: z
    .number()
    .int()
    .min(MIN_POLL_INTERVAL_SECONDS)
    .max(MAX_POLL_INTERVAL_SECONDS)
    .optional(),
});

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const caller = await readCaller(env.TOKEN_SECRET, env.DB, req);
  if (caller === "invalid") return NextResponse.json({ error: "invalid_api_key" }, { status: 401 });
  if (!caller) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sess = { userId: caller.userId };

  const { id } = await ctx.params;
  const ok = await cancelWatchForUser(env.DB, id, sess.userId);
  if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });
  return new NextResponse(null, { status: 204 });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const caller = await readCaller(env.TOKEN_SECRET, env.DB, req);
  if (caller === "invalid") return NextResponse.json({ error: "invalid_api_key" }, { status: 401 });
  if (!caller) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const sess = { userId: caller.userId };

  const json = await req.json().catch(() => null);
  const parsed = PatchBody.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  const { id } = await ctx.params;
  const user = await getUserById(env.DB, sess.userId);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const nextEmail = parsed.data.email?.toLowerCase();
  // Same rule as creation: repointing a watch at someone else's address parks it
  // until that person confirms, so an edit can't be used to route mail at a
  // stranger. Moving it back to your own address needs no confirmation.
  const needsConfirmation = nextEmail !== undefined && nextEmail !== user.email.toLowerCase();

  const mailConfigured = !!(env.RESEND_API_KEY && env.RESEND_FROM);
  if (needsConfirmation && !mailConfigured) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  if (needsConfirmation) {
    // Each such edit mails a link to someone else's inbox, and the same watch
    // can be edited again and again, so cap it before anything is changed.
    // Only for a watch that exists and is the caller's: a wrong id answers
    // 404 below without spending anything.
    if (!(await getWatchForUser(env.DB, id, sess.userId))) return NextResponse.json({ error: "not_found" }, { status: 404 });
    if (!(await takeWatchConfirmation(env.DB, sess.userId, nextEmail))) {
      return NextResponse.json(WATCH_CONFIRM_LIMITED, { status: 429 });
    }
  }

  const ok = await updateWatchForUser(env.DB, id, sess.userId, {
    label: parsed.data.label === undefined ? undefined : parsed.data.label,
    email: nextEmail,
    pollIntervalSeconds: parsed.data.pollIntervalSeconds,
    // Park it in the same write as the address change (see updateWatchForUser).
    parkUntilConfirmed: needsConfirmation,
  });
  if (!ok) return NextResponse.json({ error: "not_found" }, { status: 404 });

  if (nextEmail === undefined) return NextResponse.json({ status: "ok" });

  if (!needsConfirmation) {
    // Back to the owner's own address — release it if a previous edit had left
    // it awaiting someone else's confirmation.
    await confirmWatch(env.DB, id);
    return NextResponse.json({ status: "ok", pendingConfirmation: false });
  }

  // Already parked by the update above when in flight; this reports whether it
  // was (it matches the same rows), so a finished watch skips the email.
  const parked = await setWatchPendingForUser(env.DB, id, sess.userId);
  if (!parked) {
    // Watch is completed or cancelled — nothing is going to be mailed from it,
    // so the address change stands on its own without a confirmation round.
    return NextResponse.json({ status: "ok", pendingConfirmation: false });
  }

  const watch = await getWatchForUser(env.DB, id, sess.userId);
  const appUrl = env.APP_URL.replace(/\/$/, "");
  const confirmToken = await signToken(env.TOKEN_SECRET, confirmSubject(id, nextEmail), "confirm", CONFIRM_TTL_SECONDS);
  const confirmUrl = `${appUrl}/api/watches/confirm?token=${encodeURIComponent(confirmToken)}`;
  const tpl = confirmEmail({
    appUrl: env.APP_URL,
    confirmUrl,
    carrier: watch?.carrier ?? "",
    trackingNumber: watch?.tracking_number ?? "",
    label: watch?.label ?? null,
  });
  try {
    await sendEmail(
      { RESEND_API_KEY: env.RESEND_API_KEY, RESEND_FROM: env.RESEND_FROM, APP_URL: env.APP_URL },
      { to: nextEmail, ...tpl },
    );
  } catch (err) {
    console.error("watch confirmation email failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "send_failed" }, { status: 502 });
  }

  return NextResponse.json({ status: "ok", pendingConfirmation: true });
}
