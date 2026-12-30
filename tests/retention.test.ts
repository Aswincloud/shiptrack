import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { purgeDeliveredWatches } from "@/lib/db";
import { ACCOUNT_KEEP_SECONDS, GUEST_KEEP_SECONDS, keptUntil } from "@/lib/retention";
import { makeSqliteD1 } from "./sqlite-d1";

const NOW = 1_800_000_000;
const DAY = 86_400;
let sqlite: DatabaseSync;
let db: D1Database;

function watch(id: string, owner: "account" | "guest", status: string, finishedDaysAgo: number | null) {
  sqlite
    .prepare(
      `INSERT INTO watches (id, email, carrier, tracking_number, status, created_at, user_id, completed_at)
       VALUES (?, 'a@example.com', 'bluedart', ?, ?, 0, ?, ?)`,
    )
    .run(id, id, status, owner === "account" ? "u1" : null, finishedDaysAgo === null ? null : NOW - finishedDaysAgo * DAY);
  sqlite.prepare(`INSERT INTO events (watch_id, status, recorded_at) VALUES (?, 'delivered', 0)`).run(id);
}
const left = (sql: string) => (sqlite.prepare(sql).all() as { id: string }[]).map((r) => r.id);
const purge = () => purgeDeliveredWatches(db, NOW, { accountSeconds: ACCOUNT_KEEP_SECONDS, guestSeconds: GUEST_KEEP_SECONDS });

beforeEach(() => {
  ({ sqlite, db } = makeSqliteD1());
  sqlite
    .prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('u1', 'a@example.com', 'x', 1, 0)`)
    .run();
});

describe("deleting finished parcels", () => {
  it("keeps an account's for a year and a guest's for a week, history included", async () => {
    watch("account-8d", "account", "completed", 8);
    watch("account-364d", "account", "completed", 364);
    watch("account-365d", "account", "completed", 365);
    watch("guest-6d", "guest", "completed", 6);
    watch("guest-7d", "guest", "completed", 7);

    expect(await purge()).toBe(2);
    const kept = ["account-364d", "account-8d", "guest-6d"];
    expect(left(`SELECT id FROM watches ORDER BY id`)).toEqual(kept);
    expect(left(`SELECT watch_id AS id FROM events ORDER BY watch_id`)).toEqual(kept);
  });

  it("never touches a parcel that hasn't finished", async () => {
    watch("active", "guest", "active", null);
    watch("stopped", "account", "cancelled", null);
    watch("no-finish-time", "guest", "completed", null);
    expect(await purge()).toBe(0);
    expect(left(`SELECT id FROM watches`)).toHaveLength(3);
  });

  // A list of ids would run past D1's limit of 100 bound values per statement.
  // SQLite in tests has no such limit, so enforce it here.
  it("clears a big backlog in one go", async () => {
    const prepare = db.prepare.bind(db);
    db.prepare = (sql: string) => {
      const stmt = prepare(sql);
      const bind = stmt.bind.bind(stmt);
      stmt.bind = (...args: unknown[]) => {
        if (args.length > 100) throw new Error("too many SQL variables");
        return bind(...args);
      };
      return stmt;
    };
    for (let i = 0; i < 150; i++) watch(`w${i}`, "account", "completed", 400);
    expect(await purge()).toBe(150);
    expect(left(`SELECT watch_id AS id FROM events`)).toEqual([]);
  });

  it("shows the same date the parcel is deleted on", () => {
    expect(keptUntil(NOW).getTime() / 1000).toBe(NOW + ACCOUNT_KEEP_SECONDS);
  });
});
