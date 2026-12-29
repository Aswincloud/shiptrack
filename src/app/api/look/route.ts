import { NextRequest, NextResponse } from "next/server";
import { isCrossSiteWrite } from "@/lib/auth";
import { count } from "@/lib/counts";
import { getEnv } from "@/lib/env";
import { LOOK_COOKIE, parseLook } from "@/lib/look";

export const dynamic = "force-dynamic";

// Switch between the new and the old look (see lib/look.ts), remember it in
// this browser, and go back to the page the button was on. A plain form post:
// it works without JavaScript, and crawlers don't press it.
export async function POST(req: NextRequest) {
  const env = getEnv();
  if (isCrossSiteWrite(req, env.APP_URL)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const form = await req.formData().catch(() => null);
  const wanted = form?.get("look");
  if (wanted !== "new" && wanted !== "classic") return NextResponse.json({ error: "invalid_input" }, { status: 400 });

  // Only a real change counts, so pressing twice or reloading doesn't.
  if (parseLook(req.cookies.get(LOOK_COOKIE)?.value) !== wanted) {
    await count(env.DB, wanted === "classic" ? "look_classic" : "look_new", "site");
  }
  const res = new NextResponse(null, { status: 303, headers: { Location: backTo(req) } });
  res.headers.append("Set-Cookie", `${LOOK_COOKIE}=${wanted}; Path=/; Max-Age=${180 * 24 * 60 * 60}; HttpOnly; Secure; SameSite=Lax`);
  return res;
}

/** The page the button was pressed on, if it is one of ours. Always a path, never another site. */
function backTo(req: NextRequest): string {
  try {
    const from = new URL(req.headers.get("referer") ?? "");
    const host = req.headers.get("host");
    if (host && from.host === host && !from.pathname.startsWith("//")) return from.pathname + from.search;
  } catch {
    // no referer, or not a URL
  }
  return "/";
}
