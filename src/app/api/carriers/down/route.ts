import { NextResponse } from "next/server";
import { couriersDown } from "@/lib/courier-health";
import { getEnv } from "@/lib/env";

export const dynamic = "force-dynamic";

// Couriers that can't be reached right now, for a page that is already open.
export async function GET() {
  return NextResponse.json({ down: await couriersDown(getEnv()?.DB) }, { headers: { "Cache-Control": "no-store" } });
}
