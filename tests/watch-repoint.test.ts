import { describe, it, expect, beforeEach } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { listDueWatches, setWatchPendingForUser, updateWatchForUser } from "@/lib/db";
import { makeSqliteD1 } from "./sqlite-d1";

let sqlite: DatabaseSync;
let db: D1Database;
const NOW = 1_800_000_000;

function watch(id: string, status: string) {
  sqlite
    .prepare(
      `INSERT INTO watches (id, user_id, email, carrier, tracking_number, status, created_at, confirmed_at)
       VALUES (?, 'u1', 'owner@example.com', 'bluedart', '77612345678', ?, ?, ?)`,
    )
    .run(id, status, NOW - 3600, NOW - 3600);
}
const row = (id: string) =>
  sqlite.prepare(`SELECT email, status, confirmed_at, label FROM watches WHERE id = ?`).get(id) as {
    email: string;
    status: string;
    confirmed_at: number | null;
    label: string | null;
  };

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  db = made.db;
  sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('u1', 'owner@example.com', 'x', 1, ?)`).run(NOW);
});

// Repointing a watch at someone else's address must never leave it active for
// that address, even for the instant between two statements: the poller reads
// active rows and mails whatever address they hold.
describe("repointing a watch at an unconfirmed address", () => {
  it("changes the address and parks the watch in one write", async () => {
    watch("w1", "active");
    expect(await updateWatchForUser(db, "w1", "u1", { email: "stranger@example.com", parkUntilConfirmed: true })).toBe(true);
    // Straight after that single statement, with nothing else run:
    expect(row("w1")).toMatchObject({ email: "stranger@example.com", status: "pending", confirmed_at: null });
    expect(await listDueWatches(db, NOW, 50)).toEqual([]);
    // The route's follow-up call still reports it as parked.
    expect(await setWatchPendingForUser(db, "w1", "u1")).toBe(true);
  });

  it("does not revive a completed or cancelled watch", async () => {
    watch("done", "completed");
    watch("gone", "cancelled");
    await updateWatchForUser(db, "done", "u1", { email: "stranger@example.com", parkUntilConfirmed: true });
    await updateWatchForUser(db, "gone", "u1", { email: "stranger@example.com", parkUntilConfirmed: true });
    expect(row("done")).toMatchObject({ status: "completed", confirmed_at: NOW - 3600 });
    expect(row("gone")).toMatchObject({ status: "cancelled", confirmed_at: NOW - 3600 });
    expect(await setWatchPendingForUser(db, "done", "u1")).toBe(false);
  });

  it("leaves status alone for an ordinary edit, and for another user's watch", async () => {
    watch("w1", "active");
    expect(await updateWatchForUser(db, "w1", "u1", { label: "Mum's parcel" })).toBe(true);
    expect(row("w1")).toMatchObject({ status: "active", label: "Mum's parcel", email: "owner@example.com" });
    expect(await updateWatchForUser(db, "w1", "someone-else", { email: "stranger@example.com", parkUntilConfirmed: true })).toBe(false);
    expect(row("w1")).toMatchObject({ status: "active", email: "owner@example.com" });
  });
});
