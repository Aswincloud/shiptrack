import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { count, countsSince, indianDay, purgeOldCounts } from "@/lib/counts";
import { signToken } from "@/lib/tokens";
import { confirmSubject } from "@/lib/watch-confirm";
import { runSelfCheck } from "../workers/poller/self-check";
import { fixture } from "./helpers";
import { makeSqliteD1 } from "./sqlite-d1";

const env: Record<string, unknown> = { TOKEN_SECRET: "x".repeat(32), RESEND_API_KEY: "k", RESEND_FROM: "a@b.c", APP_URL: "https://s.example" };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));
const { GET: track } = await import("@/app/api/track/[carrier]/[tracking]/route");
const { POST: addWatch } = await import("@/app/api/watches/route");
const { POST: confirm } = await import("@/app/api/watches/confirm/route");

let sqlite: DatabaseSync;
let db: D1Database;
let courier: () => Response;
const totals = () => Object.fromEntries((sqlite.prepare(`SELECT event || ':' || carrier k, n FROM daily_counts ORDER BY 1`).all() as { k: string; n: number }[]).map((r) => [r.k, r.n]));
const look = (carrier: string, tracking: string) =>
  track(new NextRequest(`https://s.example/api/track/${carrier}/${tracking}`), { params: Promise.resolve({ carrier, tracking }) });

beforeEach(() => {
  ({ sqlite, db } = makeSqliteD1());
  env.DB = db;
  courier = () => new Response(fixture("tpc", "in_transit.txt"));
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (u: string | URL) => (new URL(u).hostname === "api.resend.com" ? Response.json({ id: "1" }) : courier()));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("daily counts", () => {
  it("counts lookups by outcome, ignoring typos and unknown couriers", async () => {
    await look("tpc", "PON8334106");
    await look("TPC", "PON8334106");
    courier = () => new Response(fixture("tpc", "notfound.txt"));
    await look("tpc", "PON8334106");
    courier = () => new Response("<html>new site</html>");
    await look("tpc", "PON8334106");
    await look("tpc", "!!");
    await look("constructor", "PON8334106");
    expect(totals()).toEqual({ "lookup_ok:tpc": 2, "lookup_not_found:tpc": 1, "lookup_error:tpc": 1 });
  });

  it("counts a guest alert when asked for, and again only once it is switched on", async () => {
    const res = await addWatch(
      new NextRequest("https://s.example/api/watches", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "g@example.com", carrier: "tpc", trackingNumber: "PON8334106" }) }),
    );
    const { id } = (await res.json()) as { id: string };
    expect(totals()).toEqual({ "alert_requested:tpc": 1 });
    const token = await signToken(String(env.TOKEN_SECRET), confirmSubject(id, "g@example.com"), "confirm", 600);
    const press = () => confirm(new NextRequest(`https://s.example/api/watches/confirm?token=${encodeURIComponent(token)}`, { method: "POST" }));
    await press();
    await press();
    expect(totals()).toEqual({ "alert_requested:tpc": 1, "alert_on:tpc": 1 });
  });

  it("stores nothing that could identify a parcel or a person", () => {
    const cols = (sqlite.prepare(`SELECT name FROM pragma_table_info('daily_counts')`).all() as { name: string }[]).map((c) => c.name);
    expect(cols).toEqual(["day", "event", "carrier", "n"]);
  });

  it("never breaks a lookup when it can't count", async () => {
    sqlite.exec(`DROP TABLE daily_counts`);
    expect((await look("tpc", "PON8334106")).status).toBe(200);
    await expect(count(undefined, "lookup_ok", "tpc")).resolves.toBeUndefined();
  });

  it("uses Indian dates, sums a window, and forgets old days", async () => {
    const now = Date.UTC(2026, 11, 29, 19) / 1000; // 30 Dec, 00:30 in India
    expect(indianDay(now)).toBe("2026-12-30");
    const add = (day: string, n: number) => sqlite.prepare(`INSERT INTO daily_counts VALUES (?, 'lookup_ok', 'tpc', ?)`).run(day, n);
    add("2026-12-30", 1);
    add("2026-12-29", 2);
    add("2026-12-28", 4);
    add("2025-01-01", 8);
    expect(await countsSince(db, now, 2)).toEqual([{ event: "lookup_ok", carrier: "tpc", n: 3 }]);
    await purgeOldCounts(db, now);
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM daily_counts`).get()).toEqual({ n: 3 });
  });
});

describe("self-check on captcha couriers", () => {
  it("goes by real lookups: reports all failing, stays quiet with too little to go on", async () => {
    const now = Date.UTC(2026, 11, 29, 9) / 1000;
    const add = (event: string, n: number) => sqlite.prepare(`INSERT INTO daily_counts VALUES ('2026-12-29', ?, 'dtdc', ?) ON CONFLICT DO UPDATE SET n = excluded.n`).run(event, n);
    const e = env as never;
    add("lookup_error", 2);
    expect((await runSelfCheck(e, now, 0)).broken).toEqual([]);
    add("poll_error", 2);
    expect((await runSelfCheck(e, now, 0)).broken).toEqual(["usage:dtdc"]);
    add("lookup_ok", 1);
    expect((await runSelfCheck(e, now, 0)).broken).toEqual([]);
  });
});
