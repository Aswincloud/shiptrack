import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { D1Database } from "@cloudflare/workers-types";
import { LIMITS } from "@/lib/rate-limit";
import { allowPublicLookup } from "@/lib/track-limit";
import { makeSqliteD1 } from "./sqlite-d1";
import { fixture } from "./helpers";

const env: Record<string, unknown> = { TRACK_RELAY_URL: "https://relay.test", TRACK_RELAY_SECRET: "x".repeat(32) };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

import { GET } from "@/app/api/track/[carrier]/[tracking]/route";

const MAX = LIMITS.costlyLookupPerIp.max;
const AWB = "7X102384333";
let db: D1Database;
let relayCalls: number;

beforeEach(() => {
  db = makeSqliteD1().db;
  env.DB = db;
  relayCalls = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      relayCalls++;
      return { ok: true, status: 200, text: async () => fixture("dtdc", "notfound.html") } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("allowPublicLookup", () => {
  it("never limits ordinary carriers", async () => {
    for (let i = 0; i < MAX * 3; i++) expect(await allowPublicLookup(db, "bluedart", "77612345678", "203.0.113.7")).toBe(true);
  });

  it("caps a costly carrier per visitor, and only that visitor", async () => {
    for (let i = 0; i < MAX; i++) expect(await allowPublicLookup(db, "dtdc", AWB, "203.0.113.7")).toBe(true);
    expect(await allowPublicLookup(db, "DTDC", AWB, "203.0.113.7")).toBe(false);
    expect(await allowPublicLookup(db, "dtdc", AWB, "198.51.100.9")).toBe(true);
  });

  it("caps India Post too, with its own budget per visitor", async () => {
    const ARTICLE = "EE123456789IN";
    for (let i = 0; i < MAX; i++) expect(await allowPublicLookup(db, "indiapost", ARTICLE, "203.0.113.8")).toBe(true);
    expect(await allowPublicLookup(db, "indiapost", ARTICLE, "203.0.113.8")).toBe(false);
    // Spending the India Post budget leaves DTDC's untouched.
    expect(await allowPublicLookup(db, "dtdc", AWB, "203.0.113.8")).toBe(true);
    // A malformed article costs nothing and isn't counted.
    expect(await allowPublicLookup(db, "indiapost", "not-an-article", "203.0.113.8")).toBe(true);
  });

  it("doesn't count a number the carrier would reject without a request", async () => {
    for (let i = 0; i < MAX * 2; i++) expect(await allowPublicLookup(db, "dtdc", "12345678901", "203.0.113.7")).toBe(true);
    expect(await allowPublicLookup(db, "dtdc", AWB, "203.0.113.7")).toBe(true);
  });

  it("fails open with no database or a failing one", async () => {
    expect(await allowPublicLookup(undefined, "dtdc", AWB, "203.0.113.7")).toBe(true);
    const broken = { prepare: () => { throw new Error("D1 down"); } } as unknown as D1Database;
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await allowPublicLookup(broken, "dtdc", AWB, "203.0.113.7")).toBe(true);
    quiet.mockRestore();
  });
});

describe("GET /api/track/dtdc/<awb>", () => {
  const lookup = (ip: string) =>
    GET(new NextRequest(`https://shiptrack.test/api/track/dtdc/${AWB}`, { headers: { "cf-connecting-ip": ip } }), {
      params: Promise.resolve({ carrier: "dtdc", tracking: AWB }),
    });

  it("answers 429 past the cap without touching the relay again", async () => {
    for (let i = 0; i < MAX; i++) expect((await lookup("203.0.113.7")).status).toBe(404); // fixture: not found
    expect(relayCalls).toBe(MAX);
    const res = await lookup("203.0.113.7");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("600");
    expect(await res.json()).toMatchObject({ error: "rate_limited" });
    expect(relayCalls).toBe(MAX);
    // Someone else is unaffected.
    expect((await lookup("198.51.100.9")).status).toBe(404);
  });
});
