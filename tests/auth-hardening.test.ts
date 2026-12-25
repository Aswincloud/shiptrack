import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { hashOtp, OAUTH_ONLY_HASH } from "@aswincloud/auth/d1";
import { hashPassword } from "@aswincloud/auth";
import { LIMITS, countEvents, reserveAttempt } from "@/lib/rate-limit";
import { claimPhoneOtpAttempt, PHONE_OTP_MAX_ATTEMPTS } from "@/lib/db";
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

import { createSessionCookie, isCrossSiteWrite, readSession } from "@/lib/auth";
import { POST as login } from "@/app/api/auth/login/route";
import { POST as changePassword } from "@/app/api/auth/change-password/route";
import { POST as requestEmailChange } from "@/app/api/auth/email-change-requests/route";
import { POST as resetPassword } from "@/app/api/auth/reset/route";
import { POST as forceReset } from "@/app/api/admin/users/[id]/force-reset/route";
import { POST as guestVerify } from "@/app/api/whatsapp/guest-otp/verify/route";

let sqlite: DatabaseSync;
let db: D1Database;
let sent: { to: string; html: string; text?: string }[];

function addUser(id: string, email: string, passwordHash: string, admin = 0) {
  sqlite
    .prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at, is_admin) VALUES (?, ?, ?, 1, 0, ?)`)
    .run(id, email, passwordHash, admin);
}
async function sessionFor(userId: string): Promise<string> {
  return (await createSessionCookie(SECRET, userId, db)).split(";")[0];
}
function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest(`${SITE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", host: "shiptrack.test", "cf-connecting-ip": "203.0.113.7", ...headers },
    body: JSON.stringify(body),
  });
}
const statuses = (rs: Response[]) => rs.map((r) => r.status);
const count = (list: number[], n: number) => list.filter((s) => s === n).length;

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  db = made.db;
  env.DB = db;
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

describe("a session cookie only counts on this site's own writes", () => {
  const req = (method: string, headers: Record<string, string>) =>
    new Request(`${SITE}/api/watches`, { method, headers: { host: "shiptrack.test", ...headers } });

  it("accepts same-origin writes, reads, and requests with no Origin", () => {
    expect(isCrossSiteWrite(req("POST", { origin: SITE }), SITE)).toBe(false);
    expect(isCrossSiteWrite(req("POST", {}), SITE)).toBe(false); // curl, API-key scripts
    expect(isCrossSiteWrite(req("GET", { origin: "https://elsewhere.example" }), SITE)).toBe(false);
    // Reached on a host other than APP_URL (local dev, a second domain).
    expect(isCrossSiteWrite(new Request("http://localhost:3000/x", { method: "POST", headers: { host: "localhost:3000", origin: "http://localhost:3000" } }), SITE)).toBe(false);
  });

  it("rejects writes from other origins, sibling subdomains included", () => {
    for (const origin of ["https://elsewhere.example", "https://support.shiptrack.test", "https://shiptrack.test.elsewhere.example", "https://shiptrack.test:8443", "null", ""]) {
      expect(isCrossSiteWrite(req("POST", { origin }), SITE), origin).toBe(true);
      expect(isCrossSiteWrite(req("DELETE", { origin }), SITE), origin).toBe(true);
    }
  });

  it("readSession ignores the cookie on such a write", async () => {
    addUser("u1", "owner@example.com", OAUTH_ONLY_HASH);
    const cookie = await sessionFor("u1");
    expect(await readSession(SECRET, post("/api/watches", {}, { cookie, origin: SITE }))).toEqual({ userId: "u1" });
    expect(await readSession(SECRET, post("/api/watches", {}, { cookie }))).toEqual({ userId: "u1" });
    expect(await readSession(SECRET, post("/api/watches", {}, { cookie, origin: "https://support.shiptrack.test" }))).toBeNull();
  });

  it("refuses a sign-in posted from another origin", async () => {
    const res = await login(post("/api/auth/login", { email: "a@example.com", password: "x" }, { origin: "https://elsewhere.example" }));
    expect(res.status).toBe(403);
  });
});

describe("guess limits hold under parallel requests", () => {
  it("reserveAttempt hands out exactly the limit, and release() gives a slot back", async () => {
    const limits: [string, typeof LIMITS.loginPerEmail][] = [["login:email:a@example.com", LIMITS.loginPerEmail]];
    const got = await Promise.all(Array.from({ length: 40 }, () => reserveAttempt(db, limits)));
    const held = got.filter((r) => r !== null);
    expect(held).toHaveLength(LIMITS.loginPerEmail.max);
    expect(await reserveAttempt(db, limits)).toBeNull();
    await held[0]!();
    expect(await countEvents(db, limits[0][0], limits[0][1].windowSec)).toBe(LIMITS.loginPerEmail.max - 1);
    expect(await reserveAttempt(db, limits)).not.toBeNull();
  });

  it("a blocked limit doesn't leave the other one spent", async () => {
    for (let i = 0; i < LIMITS.loginPerEmail.max; i++) await reserveAttempt(db, [["e", LIMITS.loginPerEmail]]);
    expect(await reserveAttempt(db, [["ip", LIMITS.loginPerIp], ["e", LIMITS.loginPerEmail]])).toBeNull();
    expect(await countEvents(db, "ip", LIMITS.loginPerIp.windowSec)).toBe(0);
  });

  it("a burst of wrong passwords at sign-in is cut off at the limit", async () => {
    const rs = await Promise.all(
      Array.from({ length: 20 }, (_, i) => login(post("/api/auth/login", { email: "nobody@example.com", password: `guess-${i}` }))),
    );
    expect(count(statuses(rs), 401)).toBe(LIMITS.loginPerEmail.max);
    expect(count(statuses(rs), 429)).toBe(20 - LIMITS.loginPerEmail.max);
  });

  it("a right password is never counted", async () => {
    addUser("u1", "owner@example.com", await hashPassword("correct horse battery"));
    for (let i = 0; i < LIMITS.loginPerEmail.max + 2; i++) {
      const res = await login(post("/api/auth/login", { email: "owner@example.com", password: "correct horse battery" }));
      expect(res.status).toBe(200);
    }
  });

  it("wrong current passwords on change-password are limited like sign-in", async () => {
    addUser("u1", "owner@example.com", await hashPassword("correct horse battery"));
    const cookie = await sessionFor("u1");
    const attempt = (currentPassword: string) =>
      changePassword(post("/api/auth/change-password", { currentPassword, newPassword: "a brand new password" }, { cookie, origin: SITE }));
    for (let i = 0; i < LIMITS.loginPerEmail.max; i++) expect((await attempt(`guess-${i}`)).status).toBe(401);
    expect((await attempt("one more guess")).status).toBe(429);
    // Even the right one now waits out the window, as at sign-in.
    expect((await attempt("correct horse battery")).status).toBe(429);
  });

  it("a WhatsApp code allows exactly its attempts, however they arrive", async () => {
    sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('u1', 'o@example.com', 'x', 1, 0)`).run();
    sqlite
      .prepare(`INSERT INTO phone_otp_codes (user_id, phone, code_hash, expires_at, attempts, created_at) VALUES ('u1', '919876543210', 'h', 9999999999, 0, 0)`)
      .run();
    const got = await Promise.all(Array.from({ length: 30 }, () => claimPhoneOtpAttempt(db, "u1", PHONE_OTP_MAX_ATTEMPTS)));
    expect(got.filter(Boolean)).toHaveLength(PHONE_OTP_MAX_ATTEMPTS);
  });

  it("a burst of guesses at a guest WhatsApp code can't include more than the cap", async () => {
    const id = "6f1c1d0e-58c7-4d6c-9d54-0d5f3f1f0a11";
    sqlite
      .prepare(
        `INSERT INTO guest_phone_otp_codes (id, phone, carrier, tracking_number, label, code_hash, expires_at, attempts, created_at)
         VALUES (?, '919876543210', 'bluedart', '77612345678', NULL, ?, 9999999999, 0, 0)`,
      )
      .run(id, await hashOtp("424242", SECRET));
    // 30 wrong guesses and, last in line, the right code.
    const codes = [...Array.from({ length: 30 }, (_, i) => String(100000 + i)), "424242"];
    const rs = await Promise.all(codes.map((code) => guestVerify(post("/api/whatsapp/guest-otp/verify", { requestId: id, code }))));
    const bodies = (await Promise.all(rs.map((r) => r.json()))) as { error?: string; attemptsLeft?: number }[];
    // Only the first five were compared at all; the right code was not one of them.
    expect(bodies.filter((b) => b.attemptsLeft !== undefined)).toHaveLength(PHONE_OTP_MAX_ATTEMPTS);
    expect(rs[rs.length - 1].status).toBe(429);
    expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM watches`).get() as { n: number }).n).toBe(0);
  });
});

describe("email change requests", () => {
  it("are capped per target address", async () => {
    addUser("u1", "owner@example.com", OAUTH_ONLY_HASH);
    const cookie = await sessionFor("u1");
    const ask = () =>
      requestEmailChange(post("/api/auth/email-change-requests", { newEmail: "someone@example.com" }, { cookie, origin: SITE }));
    for (let i = 0; i < LIMITS.sendPerEmail.max; i++) expect((await ask()).status).toBe(202);
    expect((await ask()).status).toBe(429);
    expect(sent.filter((m) => m.to === "someone@example.com")).toHaveLength(LIMITS.sendPerEmail.max);
  });
});

describe("admin force-reset", () => {
  it("mails a link that the reset endpoint accepts", async () => {
    addUser("admin", "admin@example.com", OAUTH_ONLY_HASH, 1);
    addUser("u2", "user@example.com", await hashPassword("the old password"));
    const cookie = await sessionFor("admin");
    const res = await forceReset(post("/api/admin/users/u2/force-reset", {}, { cookie, origin: SITE }), {
      params: Promise.resolve({ id: "u2" }),
    });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("user@example.com");

    const link = /https:\/\/shiptrack\.test\/reset\?token=([A-Za-z0-9._%-]+)/.exec(sent[0].html);
    expect(link).not.toBeNull();
    const token = decodeURIComponent(link![1]);
    const reset = await resetPassword(post("/api/auth/reset", { token, password: "a brand new password" }));
    expect(reset.status).toBe(200);
    // Single use: the password change moved the stamp the token was bound to.
    expect((await resetPassword(post("/api/auth/reset", { token, password: "yet another password" }))).status).toBe(400);
  });
});
