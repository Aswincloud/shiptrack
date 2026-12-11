import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import type { D1Database } from "@cloudflare/workers-types";
import { adoptGuestWatches, adoptGuestWatchesForUser, CONFIRM_TTL_SECONDS, MAX_OPEN_WATCHES_PER_USER } from "@/lib/db";

// Real SQLite with every migration applied, behind the slice of the D1 API
// these helpers use, so the SQL itself is exercised.
const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations");

function d1(sqlite: DatabaseSync): D1Database {
  const stmt = (sql: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => stmt(sql, a),
    first: async <T>() => (sqlite.prepare(sql).get(...(args as never[])) ?? null) as T,
    all: async <T>() => ({ results: sqlite.prepare(sql).all(...(args as never[])) as T[] }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...(args as never[])).changes) } }),
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}

let sqlite: DatabaseSync;
let db: D1Database;
const NOW = 1_800_000_000;
const USER = "user-1";

function guest(id: string, o: { email?: string; status?: string; created?: number; carrier?: string; tn?: string; user?: string | null } = {}) {
  sqlite
    .prepare(
      `INSERT INTO watches (id, email, carrier, tracking_number, status, created_at, user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, o.email ?? "Buyer@Example.com", o.carrier ?? "tpc", o.tn ?? `PON${id.replace(/\D/g, "") || "1"}`, o.status ?? "pending", o.created ?? NOW - 3600, o.user === undefined ? null : o.user);
}
const row = (id: string) => sqlite.prepare(`SELECT user_id, status, confirmed_at FROM watches WHERE id = ?`).get(id) as { user_id: string | null; status: string; confirmed_at: number | null };

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES (?, ?, 'x', 1, ?)`).run(USER, "buyer@example.com", NOW);
  sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES (?, ?, 'x', 1, ?)`).run("user-2", "other@example.com", NOW);
  db = d1(sqlite);
});

describe("adoptGuestWatches", () => {
  it("moves a pending guest request into the account and activates it", async () => {
    guest("w1");
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(1);
    expect(row("w1")).toEqual({ user_id: USER, status: "active", confirmed_at: NOW });
  });

  it("adopts an already-active guest watch without resetting its confirmation time", async () => {
    guest("w1", { status: "active" });
    sqlite.prepare(`UPDATE watches SET confirmed_at = ? WHERE id = 'w1'`).run(NOW - 50);
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(1);
    expect(row("w1")).toEqual({ user_id: USER, status: "active", confirmed_at: NOW - 50 });
  });

  it("leaves expired, cancelled, other-address, owned and WhatsApp rows alone", async () => {
    guest("expired", { created: NOW - CONFIRM_TTL_SECONDS - 1 });
    guest("cancelled", { status: "cancelled" });
    guest("other", { email: "someone@else.com" });
    guest("owned", { user: "user-2" });
    guest("wa", { email: "" });
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(0);
    for (const id of ["expired", "cancelled", "other", "wa"]) expect(row(id).user_id).toBeNull();
    expect(row("owned").user_id).toBe("user-2");
  });

  it("skips a shipment the account already watches", async () => {
    guest("mine", { user: USER, status: "active", tn: "PON5" });
    guest("dup", { tn: "PON5" });
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(0);
    expect(row("dup")).toMatchObject({ user_id: null, status: "pending" });
  });

  it("adopts only the newest of duplicate guest requests for one shipment", async () => {
    guest("old", { created: NOW - 600, tn: "PON8" });
    guest("new", { created: NOW - 60, tn: "PON8" });
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(1);
    expect(row("new").user_id).toBe(USER);
    expect(row("old").user_id).toBeNull();
  });

  it("adopts nothing once the account is at the cap", async () => {
    for (let i = 0; i < MAX_OPEN_WATCHES_PER_USER; i++) guest(`own${i}`, { user: USER, status: "active", tn: `PON9${i}` });
    guest("extra", { tn: "PON70" });
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(0);
    expect(row("extra").user_id).toBeNull();
  });

  it("stops at the open-watch cap, newest requests first", async () => {
    for (let i = 0; i < MAX_OPEN_WATCHES_PER_USER - 1; i++) guest(`own${i}`, { user: USER, status: "active", tn: `PON9${i}` });
    guest("older", { created: NOW - 7200, tn: "PON71" });
    guest("newer", { created: NOW - 60, tn: "PON72" });
    expect(await adoptGuestWatches(db, USER, "buyer@example.com", NOW)).toBe(1);
    expect(row("newer").user_id).toBe(USER);
    expect(row("older").user_id).toBeNull();
  });
});

describe("adoptGuestWatchesForUser", () => {
  // It reads the real clock; pin it to the fixtures' NOW so they never expire.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW * 1000);
  });
  afterEach(() => vi.useRealTimers());

  it("only adopts for a verified address", async () => {
    guest("w1");
    sqlite.prepare(`UPDATE users SET email_verified = 0 WHERE id = ?`).run(USER);
    expect(await adoptGuestWatchesForUser(db, USER)).toBe(0);
    sqlite.prepare(`UPDATE users SET email_verified = 1 WHERE id = ?`).run(USER);
    expect(await adoptGuestWatchesForUser(db, USER)).toBe(1);
  });

  it("never throws", async () => {
    const broken = { prepare: () => { throw new Error("db down"); } } as unknown as D1Database;
    expect(await adoptGuestWatchesForUser(broken, USER)).toBe(0);
  });
});
