import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { createApiKey } from "@/lib/api-keys";
import { CONFIRM_TTL_SECONDS, MAX_OPEN_WATCHES_PER_USER } from "@/lib/db";
import { makeSqliteD1 } from "./sqlite-d1";

const env: Record<string, unknown> = {
  TOKEN_SECRET: "test-secret-not-a-real-one",
  RESEND_API_KEY: "test",
  RESEND_FROM: "ShipTrack <alerts@shiptrack.test>",
  APP_URL: "https://shiptrack.test",
};
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

import { POST } from "@/app/api/watches/route";

let sqlite: DatabaseSync;
let key: string;
let sent: { to: string }[];

type Reply = { status?: string; id?: string; duplicate?: boolean; error?: string };

async function add(body: Record<string, unknown>) {
  const req = new NextRequest("https://shiptrack.test/api/watches", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify({ email: "owner@example.com", carrier: "bluedart", trackingNumber: "77612345678", ...body }),
  });
  const res = await POST(req);
  return { status: res.status, body: (await res.json()) as Reply };
}
const watchCount = () => (sqlite.prepare(`SELECT COUNT(*) AS n FROM watches`).get() as { n: number }).n;

beforeEach(async () => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
  sqlite
    .prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('u1', 'owner@example.com', 'x', 1, 0)`)
    .run();
  const created = await createApiKey(made.db as D1Database, "u1", "test");
  key = created.key;
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// Each scan mails every active watch, so two watches for one shipment and one
// address means every alert arrives twice.
describe("an account adding a shipment it already watches", () => {
  it("gets the existing watch back instead of a second one", async () => {
    const first = await add({});
    expect(first).toEqual({ status: 201, body: { status: "active", id: expect.any(String) } });

    const again = await add({});
    expect(again).toEqual({ status: 200, body: { status: "active", id: first.body.id, duplicate: true } });
    expect(watchCount()).toBe(1);
    // One "you're watching" notice, not two.
    expect(sent).toHaveLength(1);
  });

  it("matches the number and address however they are typed", async () => {
    const first = await add({ carrier: "tpc", trackingNumber: "che123456789" });
    const again = await add({ carrier: "TPC", trackingNumber: " CHE123456789 ", email: "Owner@Example.com" });
    expect(again.body).toMatchObject({ id: first.body.id, duplicate: true });
    expect(watchCount()).toBe(1);
  });

  it("still allows the same shipment for a second address, and reports a repeat of that as pending", async () => {
    await add({});
    const other = await add({ email: "friend@example.com" });
    expect(other).toEqual({ status: 201, body: { status: "pending_confirmation", id: expect.any(String) } });

    const again = await add({ email: "friend@example.com" });
    expect(again).toEqual({ status: 200, body: { status: "pending_confirmation", id: other.body.id, duplicate: true } });
    expect(watchCount()).toBe(2);
    // The friend was mailed one confirmation link, not two.
    expect(sent.filter((m) => m.to === "friend@example.com")).toHaveLength(1);
  });

  it("makes a fresh watch once the old one is cancelled, completed or its link has lapsed", async () => {
    const first = await add({});
    sqlite.prepare(`UPDATE watches SET status = 'cancelled' WHERE id = ?`).run(first.body.id!);
    const second = await add({});
    expect(second.status).toBe(201);
    sqlite.prepare(`UPDATE watches SET status = 'completed' WHERE id = ?`).run(second.body.id!);
    expect((await add({})).status).toBe(201);

    const pending = await add({ email: "friend@example.com" });
    sqlite
      .prepare(`UPDATE watches SET created_at = created_at - ? WHERE id = ?`)
      .run(CONFIRM_TTL_SECONDS + 60, pending.body.id!);
    expect((await add({ email: "friend@example.com" })).status).toBe(201);
  });

  it("does not match another account's watch for the same shipment", async () => {
    sqlite
      .prepare(
        `INSERT INTO watches (id, user_id, email, carrier, tracking_number, status, created_at)
         VALUES ('theirs', NULL, 'owner@example.com', 'bluedart', '77612345678', 'active', 0)`,
      )
      .run();
    expect((await add({})).status).toBe(201);
  });

  it("says 'already watching' rather than 'limit reached' when the account is at its cap", async () => {
    const first = await add({});
    for (let i = 1; i < MAX_OPEN_WATCHES_PER_USER; i++) {
      sqlite
        .prepare(
          `INSERT INTO watches (id, user_id, email, carrier, tracking_number, status, created_at)
           VALUES (?, 'u1', 'owner@example.com', 'bluedart', ?, 'active', 0)`,
        )
        .run(`w${i}`, String(88800000000 + i));
    }
    expect((await add({ trackingNumber: "99912345678" })).body.error).toBe("watch_limit_reached");
    expect((await add({})).body).toMatchObject({ id: first.body.id, duplicate: true });
  });
});
