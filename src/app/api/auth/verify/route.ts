import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { verifyOtp } from "@aswincloud/auth/d1";
import { createSessionCookie, isCrossSiteWrite } from "@/lib/auth";
import { adoptGuestWatchesForUser } from "@/lib/db";
import { LIMITS, RATE_LIMITED, clientIp, recordEvent, take, underLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const Body = z.object({
  email: z.string().email().max(254),
  code: z.string().regex(/^\d{6}$/),
  // Optional: the password typed by the person entering the code. When sent,
  // a still-unverified account gets THIS password (anything left pending by a
  // sign-up is ignored), so the inbox owner decides it. Too short comes back as
  // weak_password from verifyOtp; a verified account's password never changes.
  // Omitted, the request behaves exactly as before.
  password: z.string().max(200).optional(),
});

export async function POST(req: NextRequest) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }

  // This route ends by setting a session cookie, so like login it must only
  // answer this site's own pages: otherwise another site could sign a
  // visitor's browser in to an account of its choosing (login CSRF).
  if (isCrossSiteWrite(req, env.APP_URL)) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const json = await req.json().catch(() => null);
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  }

  // The library caps guesses per code; this also caps how many codes one IP
  // can work through.
  if (!(await take(env.DB, `verify:ip:${clientIp(req)}`, LIMITS.verifyPerIp))) {
    return NextResponse.json(RATE_LIMITED, { status: 429 });
  }

  const r = await verifyOtp(env.DB, {
    email: parsed.data.email.toLowerCase(),
    code: parsed.data.code,
    password: parsed.data.password,
    secret: env.TOKEN_SECRET,
  });
  if (!r.ok) {
    const status = r.error === "too_many_attempts" ? 429 : 400;
    // "invalid_code"/"weak_password" are recoverable client errors. weak_password
    // is checked before the code, so it doesn't spend a guess.
    return NextResponse.json({ error: r.error }, { status });
  }

  // The code proves the address: alerts requested with it while signed out
  // join the new account.
  await adoptGuestWatchesForUser(env.DB, r.userId);
  const cookie = await createSessionCookie(env.TOKEN_SECRET, r.userId, env.DB);
  return NextResponse.json(
    { userId: r.userId, email: r.email },
    { status: 200, headers: { "Set-Cookie": cookie } },
  );
}
