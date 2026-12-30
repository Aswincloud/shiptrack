import { describe, it, expect, beforeEach, vi } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { getWatch, listDueWatches, markPolled, MAX_POLL_BACKOFF_SECONDS, POLL_TICK_GRACE_SECONDS } from "@/lib/db";
import { processWatch } from "../workers/poller/index";
import { fixture } from "./helpers";
import { makeSqliteD1 } from "./sqlite-d1";

let sqlite: DatabaseSync;
let db: D1Database;
const NOW = 1_800_000_000;
const HOUR = 60 * 60;
const DAY = 24 * HOUR;

// A watch that has scanned before (so the never-scanned fast window doesn't
// apply), last polled `polledAgo` seconds ago after `failures` failed polls.
function watch(id: string, intervalSeconds: number, failures: number, polledAgo: number) {
  sqlite
    .prepare(
      `INSERT INTO watches (id, email, carrier, tracking_number, status, created_at, confirmed_at,
                            last_known_status, last_polled_at, poll_interval_seconds, poll_failures)
       VALUES (?, 'owner@example.com', 'bluedart', '77612345678', 'active', ?, ?, 'in_transit', ?, ?, ?)`,
    )
    .run(id, NOW - 20 * DAY, NOW - 20 * DAY, NOW - polledAgo, intervalSeconds, failures);
}
const dueIds = async () => (await listDueWatches(db, NOW, 50)).map((w) => w.id).sort();

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  db = made.db;
});

describe("poll backoff for failing watches", () => {
  it("doubles the interval per failure", async () => {
    watch("f0", 15 * 60, 0, 15 * 60);
    watch("f2-early", 15 * 60, 2, 30 * 60); // needs 60 min
    watch("f2-due", 15 * 60, 2, 60 * 60);
    expect(await dueIds()).toEqual(["f0", "f2-due"]);
  });

  it("settles at one fetch a day at the 15-minute minimum", async () => {
    watch("early", 15 * 60, 30, DAY - 2 * POLL_TICK_GRACE_SECONDS);
    watch("due", 15 * 60, 30, DAY);
    expect(await dueIds()).toEqual(["due"]);
  });

  it("never backs a slower watch off past a day", async () => {
    // 96 x 1 h used to mean 4 days, and 96 x 12 h 48 days.
    expect(MAX_POLL_BACKOFF_SECONDS).toBe(DAY);
    watch("hourly", HOUR, 30, DAY);
    watch("twelve-hourly", 12 * HOUR, 30, DAY);
    watch("twelve-hourly-early", 12 * HOUR, 30, 20 * HOUR);
    expect(await dueIds()).toEqual(["hourly", "twelve-hourly"]);
  });

  it("still waits out the watch's own interval before the cap matters", async () => {
    watch("one-failure", 12 * HOUR, 1, 13 * HOUR); // 2 x 12 h = 24 h, not yet
    expect(await dueIds()).toEqual([]);
  });

  it("goes back to the plain interval after a successful poll", async () => {
    watch("w", HOUR, 30, 0);
    await markPolled(db, "w", { pollOutcome: "ok" });
    sqlite.prepare(`UPDATE watches SET last_polled_at = ? WHERE id = 'w'`).run(NOW - HOUR);
    expect(await dueIds()).toEqual(["w"]);
  });

  // Two failures in an outage and one more just after it once left a parcel
  // unchecked for two hours while its courier had it out for delivery.
  it("only halves the pace while the courier isn't answering, however long that lasts", async () => {
    watch("w", 15 * 60, 0, 0);
    for (let i = 0; i < 20; i++) await markPolled(db, "w", { pollOutcome: "unreachable" });
    const polled = (ago: number) => sqlite.prepare(`UPDATE watches SET last_polled_at = ? WHERE id = 'w'`).run(NOW - ago);
    polled(15 * 60);
    expect(await dueIds()).toEqual([]);
    polled(30 * 60);
    expect(await dueIds()).toEqual(["w"]);
  });

  it("doesn't forget that a number was unknown because the courier then went quiet", async () => {
    watch("w", 15 * 60, 6, 0);
    await markPolled(db, "w", { pollOutcome: "unreachable" });
    expect(sqlite.prepare(`SELECT poll_failures n FROM watches`).get()).toMatchObject({ n: 6 });
  });

  it("tells the two apart when polling", async () => {
    const failures = () => (sqlite.prepare(`SELECT poll_failures n FROM watches WHERE id = 'w'`).get() as { n: number }).n;
    watch("w", 15 * 60, 1, 0);
    sqlite.exec(`UPDATE watches SET carrier = 'tpc', tracking_number = 'PON8334106'`);
    const poll = async (reply: () => Response) => {
      vi.stubGlobal("fetch", async () => reply());
      await processWatch({ DB: db, TOKEN_SECRET: "x".repeat(32), RESEND_API_KEY: "k", RESEND_FROM: "a@b.c", APP_URL: "https://s.example" }, (await getWatch(db, "w"))!);
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await poll(() => new Response("", { status: 522 }));
    expect(failures()).toBe(1);
    await poll(() => new Response(fixture("tpc", "notfound.txt")));
    expect(failures()).toBe(2);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
});
