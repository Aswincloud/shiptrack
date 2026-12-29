import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import { parseLook } from "@/lib/look";
import { makeSqliteD1 } from "./sqlite-d1";

const env: Record<string, unknown> = { APP_URL: "https://s.example" };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));
const { POST } = await import("@/app/api/look/route");

let sqlite: DatabaseSync;
const totals = () =>
  Object.fromEntries((sqlite.prepare(`SELECT event || ':' || carrier k, n FROM daily_counts ORDER BY 1`).all() as { k: string; n: number }[]).map((r) => [r.k, r.n]));
const press = (look: string, headers: Record<string, string> = {}) =>
  POST(
    new NextRequest("https://s.example/api/look", {
      method: "POST",
      headers: { host: "s.example", "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams({ look }).toString(),
    }),
  );

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
});

describe("switching looks", () => {
  it("shows the new look unless the old one was chosen", () => {
    expect([undefined, "", "junk", "new", "classic"].map(parseLook)).toEqual(["new", "new", "new", "new", "classic"]);
  });

  it("remembers the choice and goes back to the same page", async () => {
    const res = await press("classic", { referer: "https://s.example/track/tpc/PON8334106?x=1" });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/track/tpc/PON8334106?x=1");
    expect(res.headers.get("set-cookie")).toMatch(/^shiptrack_look=classic; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
  });

  it("never sends anyone to another site", async () => {
    for (const referer of ["https://evil.example/x", "https://s.example//evil.example/x", "nonsense"]) {
      expect((await press("classic", { referer })).headers.get("location")).toBe("/");
    }
    expect((await press("classic")).headers.get("location")).toBe("/");
  });

  it("counts a change, not a repeat", async () => {
    await press("classic");
    await press("classic", { cookie: "shiptrack_look=classic" });
    await press("new", { cookie: "shiptrack_look=classic" });
    await press("new");
    expect(totals()).toEqual({ "look_classic:site": 1, "look_new:site": 1 });
  });

  it("refuses other sites and unknown looks", async () => {
    expect((await press("classic", { origin: "https://evil.example" })).status).toBe(403);
    expect((await press("purple")).status).toBe(400);
    expect(totals()).toEqual({});
  });
});
