import { NextRequest } from "next/server";
import { getEnv } from "@/lib/env";
import { startOAuth, type ProviderId } from "@aswincloud/auth";
import { oauthConfig, brokerConfigured, brokerStart } from "@/lib/authpkg";
import { parcelCookie, parcelFrom } from "@/lib/after-login";

export const dynamic = "force-dynamic";

const SUPPORTED: ProviderId[] = ["google", "github", "microsoft"];

export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  const env = getEnv();
  if (!env.TOKEN_SECRET) {
    return Response.json({ error: "not_configured" }, { status: 503 });
  }
  const { provider } = await ctx.params;
  if (!SUPPORTED.includes(provider as ProviderId)) {
    return Response.json({ error: "unknown_provider" }, { status: 404 });
  }

  // The parcel to come back to, or a cleared cookie when there is none, so one
  // left by an abandoned login can't send this login somewhere unexpected.
  const parcel = parcelCookie(parcelFrom(new URL(req.url).searchParams));

  // Preferred path: relay through the central broker (no per-site OAuth client).
  if (brokerConfigured(env)) {
    const { location, setCookie } = await brokerStart(env, provider as ProviderId);
    const headers = new Headers({ Location: location });
    headers.append("Set-Cookie", setCookie);
    headers.append("Set-Cookie", parcel);
    return new Response(null, { status: 302, headers });
  }

  // Fallback: shiptrack's own provider client. startOAuth returns a 302 with the
  // signed state cookie, or a 503 Response if the provider has no credentials.
  const started = await startOAuth(oauthConfig(env), provider as ProviderId);
  const res = new Response(started.body, started);
  res.headers.append("Set-Cookie", parcel);
  return res;
}
