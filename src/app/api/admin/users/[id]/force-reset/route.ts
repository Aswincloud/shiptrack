import { NextRequest, NextResponse } from "next/server";
import { getEnv } from "@/lib/env";
import { requireAdmin } from "@/lib/auth";
import { getUserById } from "@/lib/db";
import { createPasswordResetToken } from "@aswincloud/auth/d1";
import { sendEmail, passwordResetEmail } from "@/lib/email";

export const dynamic = "force-dynamic";

const PASSWORD_RESET_TTL_SECONDS = 60 * 60;

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET || !env.RESEND_API_KEY || !env.RESEND_FROM) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const gate = await requireAdmin(env.TOKEN_SECRET, env.DB, req);
  if (gate instanceof NextResponse) return gate;

  const { id } = await ctx.params;
  const target = await getUserById(env.DB, id);
  if (!target) return NextResponse.json({ error: "not_found" }, { status: 404 });

  // Let the package make the token that /api/auth/reset checks. What it is
  // bound to (the password and email today) is the package's business: a token
  // signed by hand here breaks whenever that changes.
  const token = await createPasswordResetToken(target, {
    secret: env.TOKEN_SECRET,
    ttlSeconds: PASSWORD_RESET_TTL_SECONDS,
  });
  const resetUrl = `${env.APP_URL.replace(/\/$/, "")}/reset?token=${encodeURIComponent(token)}`;
  const tpl = passwordResetEmail({ resetUrl, ttlHours: 1 });
  try {
    await sendEmail(
      { RESEND_API_KEY: env.RESEND_API_KEY, RESEND_FROM: env.RESEND_FROM, APP_URL: env.APP_URL },
      { to: target.email, ...tpl },
    );
  } catch (err) {
    console.error("force-reset email failed:", err instanceof Error ? err.message : err);
    return NextResponse.json({ error: "send_failed" }, { status: 502 });
  }

  return NextResponse.json({ status: "ok" });
}
