import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { dailySelfCheck, runSelfCheck } from "../workers/poller/self-check";
import { fixture } from "./helpers";
import { makeSqliteD1 } from "./sqlite-d1";

const DAY = 86400;
const NINE_UTC = Date.UTC(2026, 11, 29, 9) / 1000;
let sqlite: DatabaseSync;
let db: D1Database;
let tpcBody: string;
let relayUp: boolean;
let mailUp: boolean;
let mails: { to: string; subject: string; text: string }[];
let urls: string[];
const env = () => ({ DB: db, RESEND_API_KEY: "k", RESEND_FROM: "a@b.c", APP_URL: "https://s.example", TPC_RELAY_URL: "https://relay.example/", TPC_RELAY_SECRET: "s" });
const row = (name: string) => sqlite.prepare(`SELECT * FROM self_checks WHERE name = ?`).get(name) as Record<string, unknown>;

beforeEach(() => {
  ({ sqlite, db } = makeSqliteD1());
  tpcBody = fixture("tpc", "in_transit.txt");
  relayUp = mailUp = true;
  mails = [];
  urls = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (u: string | URL, init?: RequestInit) => {
    const url = String(u);
    urls.push(url);
    if (new URL(url).hostname === "api.resend.com") {
      if (!mailUp) return new Response("down", { status: 500 });
      mails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "1" });
    }
    if (url.endsWith("/healthz")) {
      if (!relayUp) throw new TypeError("connect failed");
      return new Response("ok\n");
    }
    return new Response(tpcBody);
  });
  sqlite.exec(`INSERT INTO users (id, email, password_hash, email_verified, is_admin, created_at) VALUES ('a', 'admin@example.com', 'x', 1, 1, 0), ('b', 'user@example.com', 'x', 1, 0, 0)`);
  sqlite.exec(`INSERT INTO self_checks (name, tracking_number) VALUES ('carrier:tpc', 'PON8334106'), ('carrier:dtdc', '7X102384333'), ('carrier:indiapost', 'EE123456789IN')`);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("daily self-check", () => {
  it("is quiet when everything works, and never looks up a captcha courier", async () => {
    expect(await runSelfCheck(env(), NINE_UTC, 0)).toEqual({ broken: [], fixed: [] });
    expect(mails).toEqual([]);
    expect(row("carrier:tpc")).toMatchObject({ last_ok_at: NINE_UTC, failing_since: null });
    expect(row("relay")).toMatchObject({ last_ok_at: NINE_UTC });
    expect(urls.some((u) => /dtdc|indiapost/.test(u))).toBe(false);
  });

  it("mails admins once about a changed page, reminds weekly, and says when it's fixed", async () => {
    tpcBody = "<html>We have a new website!</html>";
    await runSelfCheck(env(), NINE_UTC, 0);
    expect(mails).toHaveLength(1);
    expect(mails[0].to).toBe("admin@example.com");
    expect(mails[0].subject).toBe("ShipTrack check: The Professional Couriers not working");
    await runSelfCheck(env(), NINE_UTC + DAY, 0);
    expect(mails).toHaveLength(1);
    await runSelfCheck(env(), NINE_UTC + 7 * DAY, 0);
    expect(mails).toHaveLength(2);
    expect(mails[1].text).toContain("for 7 days");
    tpcBody = fixture("tpc", "in_transit.txt");
    await runSelfCheck(env(), NINE_UTC + 8 * DAY, 0);
    expect(mails[2].subject).toBe("ShipTrack check: The Professional Couriers working again");
    await runSelfCheck(env(), NINE_UTC + 9 * DAY, 0);
    expect(mails).toHaveLength(3);
  });

  it("explains a sample that isn't found, and reports the relay being down", async () => {
    tpcBody = fixture("tpc", "notfound.txt");
    relayUp = false;
    const r = await runSelfCheck(env(), NINE_UTC, 0);
    expect(r.broken.sort()).toEqual(["carrier:tpc", "relay"]);
    expect(mails[0].text).toContain("replace the sample number");
    expect(mails[0].text).toContain("home server or its tunnel down");
  });

  it("tries again the next day if the report itself couldn't be mailed", async () => {
    relayUp = mailUp = false;
    await runSelfCheck(env(), NINE_UTC, 0);
    expect(row("relay").notified_at).toBeNull();
    mailUp = true;
    await runSelfCheck(env(), NINE_UTC + DAY, 0);
    expect(mails).toHaveLength(1);
  });

  it("reports a new failure even when the last 'working again' mail never went out", async () => {
    relayUp = false;
    await runSelfCheck(env(), NINE_UTC, 0);
    relayUp = true;
    mailUp = false;
    await runSelfCheck(env(), NINE_UTC + DAY, 0);
    relayUp = false;
    mailUp = true;
    await runSelfCheck(env(), NINE_UTC + 2 * DAY, 0);
    expect(mails).toHaveLength(2);
    expect(mails[1].text).toContain("can't be reached");
  });

  it("reports a relay address that has gone missing from the settings", async () => {
    await runSelfCheck(env(), NINE_UTC, 0);
    const r = await runSelfCheck({ ...env(), TPC_RELAY_URL: undefined } as never, NINE_UTC + DAY, 0);
    expect(r.broken).toContain("relay");
  });

  it("runs once a day, after 03:00 UTC", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const at = async (now: number) => {
        urls = [];
        vi.setSystemTime(now * 1000);
        await dailySelfCheck(env(), now);
        return urls.length > 0;
      };
      const midnight = NINE_UTC - 9 * 3600;
      expect(await at(midnight + 2 * 3600)).toBe(false);
      expect(await at(midnight + 3 * 3600)).toBe(true);
      expect(await at(midnight + 3 * 3600 + 900)).toBe(false);
      expect(await at(midnight + DAY + 2 * 3600 + 2700)).toBe(false);
      expect(await at(midnight + DAY + 3 * 3600)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
