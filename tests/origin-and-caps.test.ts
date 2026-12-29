import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { hashOtp } from "@aswincloud/auth/d1";
import { LIMITS } from "@/lib/rate-limit";
import { MAX_API_KEYS_PER_USER } from "@/lib/api-keys";
import { purgeDeliveredWatches } from "@/lib/db";
import { makeSqliteD1 } from "./sqlite-d1";

const SECRET = "test-secret-not-a-real-one";
const SITE = "https://shiptrack.test";
const env: Record<string, unknown> = {
  TOKEN_SECRET: SECRET,
  RESEND_API_KEY: "test",
  RESEND_FROM: "ShipTrack <alerts@shiptrack.test>",
  APP_URL: SITE,
};
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

import { createSessionCookie } from "@/lib/auth";
import { POST as verify } from "@/app/api/auth/verify/route";
import { POST as logout } from "@/app/api/auth/logout/route";
import { POST as addWatch } from "@/app/api/watches/route";
import { PATCH as editWatch } from "@/app/api/watches/[id]/route";
import { POST as addKey } from "@/app/api/api-keys/route";
import { POST as adminEmail } from "@/app/api/admin/users/[id]/email/route";

let sqlite: DatabaseSync;
let db: D1Database;
let sent: { to: string }[];
let mailStatus: number;

function addUser(id: string, email: string, admin = 0) {
  sqlite
    .prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at, is_admin) VALUES (?, ?, 'x', 1, 0, ?)`)
    .run(id, email, admin);
}
function addWatchRow(id: string, userId: string, email: string, status = "active") {
  sqlite
    .prepare(
      `INSERT INTO watches (id, user_id, email, carrier, tracking_number, status, created_at, confirmed_at, completed_at)
       VALUES (?, ?, ?, 'bluedart', '77612345678', ?, 0, 0, ?)`,
    )
    .run(id, userId, email, status, status === "completed" ? 1000 : null);
}
async function sessionFor(userId: string): Promise<string> {
  return (await createSessionCookie(SECRET, userId, db)).split(";")[0];
}
function request(method: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`${SITE}${path}`, {
    method,
    headers: { "content-type": "application/json", host: "shiptrack.test", "cf-connecting-ip": "203.0.113.7", ...headers },
    body: JSON.stringify(body),
  });
}
const idParam = (id: string) => ({ params: Promise.resolve({ id }) });
const count = (list: number[], n: number) => list.filter((s) => s === n).length;

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  db = made.db;
  env.DB = db;
  sent = [];
  mailStatus = 200;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      if (mailStatus === 200) sent.push(JSON.parse(init.body));
      return { ok: mailStatus === 200, status: mailStatus, text: async () => "" } as unknown as Response;
    }),
  );
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// Both routes change the visitor's session cookie, so like login they must
// only answer this site's own pages.
describe("routes that set or clear the session cookie", () => {
  async function pendingSignup() {
    sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('new', 'new@example.com', 'x', 0, 0)`).run();
    sqlite
      .prepare(`INSERT INTO otp_codes (email, code_hash, expires_at, attempts, created_at) VALUES ('new@example.com', ?, 9999999999, 0, 0)`)
      .run(await hashOtp("424242", SECRET));
  }
  const code = { email: "new@example.com", code: "424242" };

  it("verify refuses another site's request and leaves the code unspent", async () => {
    await pendingSignup();
    const res = await verify(request("POST", "/api/auth/verify", code, { origin: "https://elsewhere.example", "content-type": "text/plain" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
    // The real visitor can still finish signing up.
    const own = await verify(request("POST", "/api/auth/verify", code, { origin: SITE }));
    expect(own.status).toBe(200);
    expect(own.headers.get("set-cookie")).toContain("shiptrack_session=");
  });

  it("verify still answers a client that sends no Origin", async () => {
    await pendingSignup();
    expect((await verify(request("POST", "/api/auth/verify", code))).status).toBe(200);
  });

  it("logout refuses another site's form, and still works from this site", async () => {
    const form = (origin: string) =>
      new NextRequest(`${SITE}/api/auth/logout`, {
        method: "POST",
        headers: { host: "shiptrack.test", origin, "content-type": "application/x-www-form-urlencoded" },
        body: "",
      });
    const foreign = await logout(form("https://elsewhere.example"));
    expect(foreign.status).toBe(403);
    expect(foreign.headers.get("set-cookie")).toBeNull();
    const own = await logout(form(SITE));
    expect(own.status).toBe(303);
    expect(own.headers.get("set-cookie")).toContain("Max-Age=0");
  });
});

// Pointing a watch at someone else's address mails that address a link. The
// cap on open watches doesn't bound it: one watch can be repointed again and
// again, and a watch can be cancelled and requested again.
describe("confirmation links an account can have mailed to other people", () => {
  const perAddress = LIMITS.watchConfirmPerAddress.max;
  let cookie: string;
  beforeEach(async () => {
    addUser("u1", "owner@example.com");
    addWatchRow("w1", "u1", "owner@example.com");
    cookie = await sessionFor("u1");
  });
  const edit = (id: string, email: string) => editWatch(request("PATCH", `/api/watches/${id}`, { email }, { cookie, origin: SITE }), idParam(id));

  it("stops repeated edits mailing the same address", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < perAddress + 3; i++) statuses.push((await edit("w1", "stranger@example.com")).status);
    expect(count(statuses, 200)).toBe(perAddress);
    expect(count(statuses, 429)).toBe(3);
    expect(sent.filter((m) => m.to === "stranger@example.com")).toHaveLength(perAddress);
  });

  it("leaves a refused edit unapplied", async () => {
    for (let i = 0; i < perAddress; i++) await edit("w1", "stranger@example.com");
    // Back to the owner's own address: never limited, and active again.
    expect((await edit("w1", "owner@example.com")).status).toBe(200);
    const refused = await edit("w1", "stranger@example.com");
    expect(refused.status).toBe(429);
    expect(((await refused.json()) as { error: string }).error).toBe("rate_limited");
    expect(sqlite.prepare(`SELECT email, status FROM watches WHERE id = 'w1'`).get()).toMatchObject({ email: "owner@example.com", status: "active" });
  });

  it("caps one account across many addresses, without touching other accounts", async () => {
    const perUser = LIMITS.watchConfirmPerUser.max;
    const statuses: number[] = [];
    for (let i = 0; i < perUser + 2; i++) statuses.push((await edit("w1", `person${i}@example.com`)).status);
    expect(count(statuses, 200)).toBe(perUser);
    expect(sent).toHaveLength(perUser);

    addUser("u2", "other@example.com");
    addWatchRow("w2", "u2", "other@example.com");
    const other = await sessionFor("u2");
    const res = await editWatch(request("PATCH", "/api/watches/w2", { email: "friend@example.com" }, { cookie: other, origin: SITE }), idParam("w2"));
    expect(res.status).toBe(200);
  });

  it("spends nothing on a watch that isn't the caller's", async () => {
    for (let i = 0; i < perAddress + 2; i++) expect((await edit("nope", "stranger@example.com")).status).toBe(404);
    expect((await edit("w1", "stranger@example.com")).status).toBe(200);
  });

  it("counts new watches for that address against the same cap", async () => {
    const add = (trackingNumber: string) =>
      addWatch(request("POST", "/api/watches", { email: "stranger@example.com", carrier: "bluedart", trackingNumber }, { cookie, origin: SITE }));
    const statuses: number[] = [];
    for (let i = 0; i < perAddress + 2; i++) statuses.push((await add(`7761234${String(1000 + i)}`)).status);
    expect(count(statuses, 201)).toBe(perAddress);
    expect(count(statuses, 429)).toBe(2);
    expect(sent).toHaveLength(perAddress);
    // Refused requests left no watch behind.
    expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM watches WHERE email = 'stranger@example.com'`).get() as { n: number }).n).toBe(perAddress);
    // The account's own address is not affected.
    const own = await addWatch(request("POST", "/api/watches", { email: "owner@example.com", carrier: "bluedart", trackingNumber: "77612349999" }, { cookie, origin: SITE }));
    expect(own.status).toBe(201);
  });
});

describe("the cap on active API keys", () => {
  it("holds when requests arrive together", async () => {
    addUser("u1", "owner@example.com");
    const cookie = await sessionFor("u1");
    const replies = await Promise.all(
      Array.from({ length: MAX_API_KEYS_PER_USER + 7 }, (_, i) => addKey(request("POST", "/api/api-keys", { name: `key ${i}` }, { cookie, origin: SITE }))),
    );
    const statuses = replies.map((r) => r.status);
    expect(count(statuses, 201)).toBe(MAX_API_KEYS_PER_USER);
    expect(count(statuses, 409)).toBe(7);
    expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM api_keys WHERE user_id = 'u1' AND revoked_at IS NULL`).get() as { n: number }).n).toBe(MAX_API_KEYS_PER_USER);
  });
});

describe("the sweep of delivered watches", () => {
  // D1 refuses a statement with more than 100 bound values; SQLite in tests
  // doesn't, so count them here.
  function d1WithBindLimit(): D1Database {
    const real = db as unknown as { prepare: (sql: string) => { bind: (...a: unknown[]) => unknown } };
    return {
      prepare: (sql: string) => {
        const stmt = real.prepare(sql);
        return {
          ...stmt,
          bind: (...args: unknown[]) => {
            if (args.length > 100) throw new Error("too many SQL variables");
            return stmt.bind(...args);
          },
        };
      },
    } as unknown as D1Database;
  }

  it("clears a backlog larger than one statement can name", async () => {
    addUser("u1", "owner@example.com");
    for (let i = 0; i < 150; i++) {
      addWatchRow(`done${i}`, "u1", "owner@example.com", "completed");
      sqlite.prepare(`INSERT INTO events (watch_id, status, recorded_at) VALUES (?, 'delivered', 1000)`).run(`done${i}`);
    }
    addWatchRow("live", "u1", "owner@example.com");
    sqlite.prepare(`INSERT INTO events (watch_id, status, recorded_at) VALUES ('live', 'in_transit', 1000)`).run();
    // One finished too recently to go yet.
    addWatchRow("fresh", "u1", "owner@example.com", "completed");
    sqlite.prepare(`UPDATE watches SET completed_at = 9000 WHERE id = 'fresh'`).run();

    expect(await purgeDeliveredWatches(d1WithBindLimit(), 10_000, 5_000)).toBe(150);
    const left = (sqlite.prepare(`SELECT id FROM watches ORDER BY id`).all() as { id: string }[]).map((r) => r.id);
    expect(left).toEqual(["fresh", "live"]);
    expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM events`).get() as { n: number }).n).toBe(1);
  });
});

describe("an admin emailing a user", () => {
  it("reports a mail provider failure instead of crashing", async () => {
    addUser("admin", "admin@example.com", 1);
    addUser("u1", "owner@example.com");
    const cookie = await sessionFor("admin");
    mailStatus = 500;
    const res = await adminEmail(request("POST", "/api/admin/users/u1/email", { subject: "Hello", message: "A note" }, { cookie, origin: SITE }), idParam("u1"));
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe("send_failed");
  });
});
