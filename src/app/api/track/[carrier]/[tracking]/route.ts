import { NextRequest, NextResponse } from "next/server";
import { getCarrier } from "@/carriers/registry";
import { CarrierError, trackOptionsFromEnv } from "@/carriers/types";
import { getEnv } from "@/lib/env";
import { clientIp } from "@/lib/rate-limit";
import { allowPublicLookup, LOOKUP_LIMITED_MESSAGE } from "@/lib/track-limit";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ carrier: string; tracking: string }> },
) {
  const { carrier: carrierId, tracking } = await ctx.params;
  const carrier = getCarrier(carrierId);
  if (!carrier) {
    return NextResponse.json({ error: "carrier_not_supported", carrier: carrierId }, { status: 404 });
  }

  const env = getEnv();
  if (!(await allowPublicLookup(env?.DB, carrierId, tracking, clientIp(req)))) {
    return NextResponse.json(
      { error: "rate_limited", message: LOOKUP_LIMITED_MESSAGE },
      { status: 429, headers: { "Retry-After": "600", "Cache-Control": "no-store" } },
    );
  }
  try {
    const result = await carrier.track(tracking, trackOptionsFromEnv(env));
    const { raw: _raw, ...publicResult } = result;
    return NextResponse.json(publicResult, {
      headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" },
    });
  } catch (err) {
    if (err instanceof CarrierError) {
      return NextResponse.json({ error: err.code, message: err.message }, { status: err.status });
    }
    // carrierFetch() wraps a timeout while connecting; one that fires while the
    // body is still arriving surfaces here from res.text()/res.json().
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return NextResponse.json({ error: "upstream_error", message: `${carrier.name} did not answer in time` }, { status: 504 });
    }
    return NextResponse.json({ error: "internal_error" }, { status: 500 });
  }
}
