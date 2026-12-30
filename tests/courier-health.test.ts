import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { CourierNotice } from "@/app/components/CourierNotice";
import { couriersDown, noteCourier } from "@/lib/courier-health";
import { listDueWatches } from "@/lib/db";
import { recheckFailingCouriers } from "../workers/poller/courier-recheck";
import { fixture } from "./helpers";
import { makeSqliteD1 } from "./sqlite-d1";

const env: Record<string, unknown> = {};
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));
const { GET: track } = await import("@/app/api/track/[carrier]/[tracking]/route");

const START = Date.UTC(2026, 11, 30, 6, 45);
let sqlite: DatabaseSync;
let db: D1Database;
let asked: string[];
let up: boolean;
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);
const fail = (carrier = "tpc") => noteCourier(db, "lookup_error", carrier);
const down = async () => (await couriersDown(db)).map((d) => d.carrier);
const sample = (carrier: string, n: string) => sqlite.prepare(`INSERT INTO self_checks (name, tracking_number) VALUES (?, ?)`).run(`carrier:${carrier}`, n);

beforeEach(() => {
  ({ sqlite, db } = makeSqliteD1());
  env.DB = db;
  asked = [];
  up = false;
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (u: string | URL) => {
    asked.push(new URL(u).hostname);
    return up ? new Response(fixture("tpc", "in_transit.txt")) : new Response("", { status: 522 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("telling visitors a courier can't be reached", () => {
  it("takes several failures in a row, over a few minutes", async () => {
    await fail();
    await fail();
    await fail();
    later(6);
    expect(await down()).toEqual([]); // someone pressing "Try again", and nothing since
    await fail();
    expect(await couriersDown(db)).toEqual([{ carrier: "tpc", since: START / 1000 }]);
  });

  it("is over with the first answer, 'not found' included", async () => {
    for (const answer of ["lookup_ok", "lookup_not_found", "poll_ok"] as const) {
      for (let i = 0; i < 4; i++) { await fail(); later(3); }
      expect(await down()).toEqual(["tpc"]);
      await noteCourier(db, answer, "tpc");
      expect(await down()).toEqual([]);
    }
  });

  it("counts failures however far apart, but goes quiet an hour after the last", async () => {
    await fail(); later(180); await fail(); later(180); await fail();
    expect(await down()).toEqual(["tpc"]);
    later(61);
    expect(await down()).toEqual([]);
    await fail(); // still no answer: say so again, since the first one
    expect(await couriersDown(db)).toEqual([{ carrier: "tpc", since: START / 1000 }]);
  });

  it("ignores typos and rate limits, and never breaks a page", async () => {
    await noteCourier(db, null, "tpc");
    expect(sqlite.prepare(`SELECT COUNT(*) n FROM courier_health`).get()).toMatchObject({ n: 0 });
    sqlite.exec(`DROP TABLE courier_health`);
    await fail();
    expect(await down()).toEqual([]);
    expect(await couriersDown(null)).toEqual([]);
  });

  it("follows real lookups", async () => {
    const look = () => track(new NextRequest("https://s.example/api/track/tpc/PON8334106"), { params: Promise.resolve({ carrier: "tpc", tracking: "PON8334106" }) });
    for (let i = 0; i < 3; i++) { expect((await look()).status).toBe(502); later(3); }
    expect(await down()).toEqual(["tpc"]);
    up = true;
    expect((await look()).status).toBe(200);
    expect(await down()).toEqual([]);
  });
});

describe("the poller asking whether it's back", () => {
  it("asks only couriers that are failing, and clears the notice", async () => {
    sample("tpc", "PON8334106");
    sample("akr", "A1234567");
    await recheckFailingCouriers({ DB: db } as never);
    expect(asked).toEqual([]);

    await fail(); later(15);
    await recheckFailingCouriers({ DB: db } as never); later(15);
    await recheckFailingCouriers({ DB: db } as never);
    expect(asked).toHaveLength(2);
    expect(await down()).toEqual(["tpc"]);
    up = true;
    await recheckFailingCouriers({ DB: db } as never);
    expect(await down()).toEqual([]);
  });

  it("never spends a captcha on it", async () => {
    sample("dtdc", "7X102384333");
    for (let i = 0; i < 3; i++) await fail("dtdc");
    await recheckFailingCouriers({ DB: db } as never);
    expect(asked).toEqual([]);
  });

  it("has that courier's parcels checked on the next run when an outage ends", async () => {
    const HALF_DAY = 12 * 3600;
    const add = (id: string, carrier: string) =>
      sqlite
        .prepare(
          `INSERT INTO watches (id, email, carrier, tracking_number, status, created_at, confirmed_at, last_known_status, poll_interval_seconds, poll_failures, last_polled_at)
           VALUES (?, 'a@example.com', ?, ?, 'active', 0, 0, 'in_transit', ?, 2, ?)`,
        )
        .run(id, carrier, id, HALF_DAY, Date.now() / 1000);
    add("a", "tpc");
    add("b", "akr");
    const due = async () => (await listDueWatches(db, Math.floor(Date.now() / 1000), 50)).map((w) => w.id);
    // Quick retries, then an answer: a blip, so nothing changes.
    for (let i = 0; i < 3; i++) await fail();
    await noteCourier(db, "lookup_ok", "tpc");
    expect(await due()).toEqual([]);
    for (let i = 0; i < 3; i++) { await fail(); later(3); }
    expect(await due()).toEqual([]);
    await noteCourier(db, "lookup_ok", "tpc");
    expect(await due()).toEqual(["a"]);
  });
});

describe("the notice", () => {
  const html = (...ids: string[]) => renderToStaticMarkup(createElement(CourierNotice, { initial: ids.map((carrier) => ({ carrier, since: START / 1000 })) }));
  it("names the couriers, and isn't there when all is well", () => {
    expect(html()).toBe("");
    expect(html("stcourier")).toContain("<strong>We can’t reach ST Courier right now</strong> (since 30 Dec, 12:15 pm). Alerts will carry on once it’s back.");
    expect(html("stcourier", "tpc", "akr")).toContain(
      "<strong>We can’t reach ST Courier, The Professional Couriers and AKR Express right now</strong>. Alerts will carry on once they’re back.",
    );
  });
});
