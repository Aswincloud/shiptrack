import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { readSession } from "@/lib/auth";
import { changePassword } from "@aswincloud/auth/d1";
import { revokeAllApiKeys } from "@/lib/api-keys";
import { getUserById } from "@/lib/db";
import { RATE_LIMITED, passwordGuessLimits, reserveAttempt } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const Body = z.object({
  // Optional only when the account has never had a real password (OAuth-only).
  currentPassword: z.string().min(1).optional(),
  newPassword: z.string().min(8).max(200),
});

export async function POST(req: NextRequest) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) return NextResponse.json({ error: "not_configured" }, { status: 503 });

  const sess = await readSession(env.TOKEN_SECRET, req);
  if (!sess) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const json = await req.json().catch(() => null);
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });

  // Same failed-guess limits as login: without them a stolen session could
  // try current passwords here without end.
  const user = await getUserById(env.DB, sess.userId);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const release = parsed.data.currentPassword
    ? await reserveAttempt(env.DB, passwordGuessLimits(req, user.email))
    : async () => {};
  if (!release) return NextResponse.json(RATE_LIMITED, { status: 429 });

  // The flow honors the OAUTH_ONLY_HASH sentinel: OAuth-only accounts set a
  // first password without a current one (they're authed via the session).
  const r = await changePassword(env.DB, {
    userId: sess.userId,
    currentPassword: parsed.data.currentPassword,
    newPassword: parsed.data.newPassword,
  });
  // Only a wrong current password stays counted.
  if (r.ok || r.error !== "invalid_credentials") await release();
  if (!r.ok) {
    if (r.error === "not_found") return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    if (r.error === "current_password_required") return NextResponse.json({ error: "current_password_required" }, { status: 400 });
    if (r.error === "invalid_credentials") return NextResponse.json({ error: "invalid_credentials" }, { status: 401 });
    return NextResponse.json({ error: "invalid_input" }, { status: 400 }); // weak_password
  }
  // The new password changes the security stamp, which signs out every other
  // session. API keys don't use sessions, so revoke them too: a changed
  // password usually means the old one leaked.
  await revokeAllApiKeys(env.DB, sess.userId);
  return NextResponse.json({ status: "ok" });
}
