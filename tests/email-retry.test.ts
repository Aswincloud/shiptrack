import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { processWatch } from "../workers/poller/index";
import { GIVE_UP_SECONDS, retryFailedEmails } from "../workers/poller/email-retry";
import { getWatch } from "@/lib/db";
import { headline } from "@/lib/journey";
import { getCarrier } from "@/carriers/registry";
import { fixture } from "./helpers";
import { makeSqliteD1 } from "./sqlite-d1";

const NOW = 1_800_000_000;
let sqlite: DatabaseSync;
let db: D1Database;
let mailUp: boolean;
let mailStatus: number;
let mails: { to: string; subject: string; text: string }[];
let feed: string;
type Env = Parameters<typeof processWatch>[0];
const env = () =>
  ({ DB: db, TOKEN_SECRET: "x".repeat(32), RESEND_API_KEY: "k", RESEND_FROM: "a@b.c", APP_URL: "https://s.example" }) as Env;
const retry = (now: number) => retryFailedEmails(env() as never, now, async (id) => `https://s.example/u?${id}`, 0);
const waiting = () => sqlite.prepare(`SELECT * FROM email_retries`).all() as { watch_id: string; new_status: string; old_status: string; attempts: number; next_attempt_at: number }[];
const events = () => (sqlite.prepare(`SELECT COUNT(*) n FROM events`).get() as { n: number }).n;

beforeEach(() => {
  ({ sqlite, db } = makeSqliteD1());
  mailUp = true;
  mailStatus = 503;
  mails = [];
  feed = fixture("tpc", "in_transit.txt");
  vi.useFakeTimers({ now: NOW * 1000, toFake: ["Date"] });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string | URL, init?: RequestInit) => {
    if (new URL(url).hostname === "api.resend.com") {
      if (!mailUp) return new Response("down", { status: mailStatus });
      mails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "1" });
    }
    return new Response(feed);
  });
  sqlite
    .prepare(`INSERT INTO watches (id, email, carrier, tracking_number, status, created_at, confirmed_at, last_known_status) VALUES ('w1', 'me@example.com', 'tpc', 'PON8334106', 'active', ?, ?, 'picked_up')`)
    .run(NOW - 1000, NOW - 1000);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const poll = async () => processWatch(env(), (await getWatch(db, "w1"))!);

describe("alert email retries", () => {
  it("keeps an alert whose email failed, and sends it once mail works", async () => {
    mailUp = false;
    await poll();
    expect(waiting()).toMatchObject([{ watch_id: "w1", new_status: "in_transit", old_status: "picked_up", attempts: 0 }]);
    // The scan is handled: polling again neither records nor mails it twice.
    await poll();
    expect(events()).toBe(1);

    expect(await retry(NOW + 60)).toBe(0); // not due yet
    expect(await retry(NOW + 900)).toBe(0); // still down
    expect(waiting()[0]).toMatchObject({ attempts: 1, next_attempt_at: NOW + 900 + 1800 });
    mailUp = true;
    expect(await retry(NOW + 900 + 1800)).toBe(1);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "me@example.com" });
    expect(mails[0].text).toContain("https://s.example/u?w1");
    expect(waiting()).toEqual([]);
    expect(await retry(NOW + 90_000)).toBe(0);
    expect(mails).toHaveLength(1);
  });

  it("still delivers 'Delivered', after which the watch is never polled again", async () => {
    mailUp = false;
    feed = fixture("tpc", "delivered.txt");
    await poll();
    expect((await getWatch(db, "w1"))!.status).toBe("completed");
    mailUp = true;
    expect(await retry(NOW + 900)).toBe(1);
    expect(mails[0].subject).toMatch(/Delivered/);
  });

  it("says the same as the tracking page, and only the status on a retry", async () => {
    feed = fixture("tpc", "delivered.txt");
    const page = headline(await getCarrier("tpc")!.track("PON8334106"));
    expect(page).toMatch(/^Delivered in /);
    await poll();
    expect(mails[0].subject).toBe(`PON8334106: ${page}`);
    sqlite.exec(`UPDATE watches SET status = 'active', last_event_hash = NULL`);
    mailUp = false;
    await poll();
    mailUp = true;
    await retry(NOW + 900);
    expect(mails[1].subject).toBe("PON8334106: Delivered");
  });

  it("drops the waiting alert when a newer one gets through", async () => {
    mailUp = false;
    await poll();
    mailUp = true;
    feed = fixture("tpc", "delivered.txt");
    await poll();
    expect(waiting()).toEqual([]);
    expect(await retry(NOW + 90_000)).toBe(0);
    expect(mails).toHaveLength(1);
  });

  it("replaces an older waiting alert, keeping the status the reader last saw", async () => {
    mailUp = false;
    await poll();
    feed = fixture("tpc", "delivered.txt");
    await poll();
    expect(waiting()).toMatchObject([{ new_status: "delivered", old_status: "picked_up", attempts: 0 }]);
  });

  it("mails nobody after they stop alerts or repoint the watch, and gives up in the end", async () => {
    for (const status of ["cancelled", "pending"]) {
      sqlite.exec(`DELETE FROM email_retries; UPDATE watches SET status = 'active', last_event_hash = NULL`);
      mailUp = false;
      await poll();
      sqlite.prepare(`UPDATE watches SET status = ?`).run(status);
      mailUp = true;
      expect(await retry(NOW + 900), status).toBe(0);
      expect(waiting()).toEqual([]);
    }
    sqlite.exec(`UPDATE watches SET status = 'active', last_event_hash = NULL`);
    mailUp = false;
    await poll();
    mailUp = true;
    expect(await retry(NOW + GIVE_UP_SECONDS + 1)).toBe(0);
    expect(waiting()).toEqual([]);
    expect(mails).toEqual([]);
  });

  it("stops after a few failures in a row instead of working through the list", async () => {
    mailUp = false;
    for (let i = 0; i < 8; i++) {
      sqlite.prepare(`INSERT INTO watches (id, email, carrier, tracking_number, status, created_at) VALUES (?, 'a@b.c', 'tpc', 'PON1234567', 'active', ?)`).run(`x${i}`, NOW);
      sqlite.prepare(`INSERT INTO email_retries (watch_id, id, email, new_status, description, next_attempt_at, created_at) VALUES (?, ?, 'a@b.c', 'in_transit', 'd', ?, ?)`).run(`x${i}`, `r${i}`, NOW, NOW);
    }
    await retry(NOW);
    expect(waiting().filter((r) => r.attempts > 0)).toHaveLength(3);
  });

  it("treats being rate-limited as 'later', not as a failed attempt", async () => {
    mailUp = false;
    await poll();
    mailStatus = 429;
    await retry(NOW + 900);
    expect(waiting()).toMatchObject([{ attempts: 0, next_attempt_at: NOW + 1800 }]);
  });

  it("never goes to an address that wasn't the one that agreed", async () => {
    mailUp = false;
    feed = fixture("tpc", "delivered.txt");
    await poll();
    // A completed watch can be repointed without the new address confirming.
    sqlite.exec(`UPDATE watches SET email = 'someone@else.example'`);
    mailUp = true;
    expect(await retry(NOW + 900)).toBe(0);
    expect(mails).toEqual([]);
    expect(waiting()).toEqual([]);
  });

  it("drops an alert overtaken by a different final outcome", async () => {
    mailUp = false;
    await poll();
    sqlite.exec(`UPDATE watches SET status = 'completed', last_known_status = 'delivered'`);
    mailUp = true;
    expect(await retry(NOW + 900)).toBe(0);
    expect(mails).toEqual([]);
  });

  it("removes only its own row when a newer alert took its place mid-send", async () => {
    mailUp = false;
    await poll();
    mailUp = true;
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (u: string, i?: RequestInit) => {
      if (new URL(u).hostname === "api.resend.com") sqlite.exec(`UPDATE email_retries SET id = 'newer', new_status = 'delivered'`);
      return real(u, i);
    });
    await retry(NOW + 900);
    expect(waiting()).toMatchObject([{ new_status: "delivered" }]);
  });

  it("goes when the watch is deleted, whoever deletes it", async () => {
    mailUp = false;
    await poll();
    sqlite.exec(`DELETE FROM watches WHERE id = 'w1'`);
    expect(waiting()).toEqual([]);
  });

  it("does the whole alert again if the failure can't even be written down", async () => {
    mailUp = false;
    sqlite.exec(`ALTER TABLE email_retries RENAME TO gone`);
    await expect(poll()).rejects.toThrow();
    expect((await getWatch(db, "w1"))!.last_event_hash).toBeNull();
    sqlite.exec(`ALTER TABLE gone RENAME TO email_retries`);
    mailUp = true;
    await poll();
    expect(mails).toHaveLength(1);
  });
});
