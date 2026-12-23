import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { makeSqliteD1 } from "./sqlite-d1";

// Route-level tests for sign-up → emailed code → verify, against real SQLite
// with every migration applied. Outgoing email (Resend) is captured instead of
// sent, so the test can read the code the inbox would get.

const env: Record<string, unknown> = {
  TOKEN_SECRET: "test-secret-not-a-real-one",
  RESEND_API_KEY: "re_test",
  RESEND_FROM: "ShipTrack <test@shiptrack.test>",
  APP_URL: "https://shiptrack.test",
};
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => ({ env }),
}));

import { POST as signupPOST } from "@/app/api/auth/signup/route";
import { POST as verifyPOST } from "@/app/api/auth/verify/route";
import { POST as loginPOST } from "@/app/api/auth/login/route";

const EMAIL = "someone@example.com";
const FIRST_PW = "first-password-1";
const SECOND_PW = "second-password-2";

let sqlite: DatabaseSync;
let inbox: { to: string; subject: string }[];

function post(handler: (req: NextRequest) => Promise<Response>, path: string, body: unknown) {
  return handler(
    new NextRequest(`https://shiptrack.test${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "203.0.113.9" },
      body: JSON.stringify(body),
    }),
  );
}
const signup = (password: string) => post(signupPOST, "/api/auth/signup", { email: EMAIL, password });
const verify = (body: Record<string, unknown>) => post(verifyPOST, "/api/auth/verify", { email: EMAIL, ...body });
const login = (password: string) => post(loginPOST, "/api/auth/login", { email: EMAIL, password });

/** The code in the most recent email to EMAIL. */
function latestCode(): string {
  const mail = inbox.filter((m) => m.to === EMAIL).at(-1);
  const code = mail?.subject.match(/\b(\d{6})\b/)?.[1];
  if (!code) throw new Error("no code emailed");
  return code;
}
/** Move the current code's send time back past the resend cooldown. */
function ageCurrentCode() {
  sqlite.prepare(`UPDATE otp_codes SET created_at = created_at - 3600 WHERE email = ?`).run(EMAIL);
}
const userRow = () =>
  sqlite.prepare(`SELECT email_verified, password_hash FROM users WHERE email = ?`).get(EMAIL) as
    | { email_verified: number; password_hash: string }
    | undefined;

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  // Added at runtime by @aswincloud/auth (once per isolate), so a fresh
  // database per test needs it up front.
  sqlite.exec(`ALTER TABLE otp_codes ADD COLUMN pending_password_hash TEXT`);
  env.DB = made.db as D1Database;
  inbox = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).startsWith("https://api.resend.com/")) {
        const b = JSON.parse(String(init?.body)) as { to: string; subject: string };
        inbox.push({ to: b.to, subject: b.subject });
        return new Response(JSON.stringify({ id: "test" }), { status: 200 });
      }
      throw new Error(`unexpected fetch ${url}`);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("verify with a password", () => {
  it("the password sent with the code wins over one a later sign-up left pending", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    ageCurrentCode();
    // A second sign-up for the same unverified address, with another password.
    expect((await signup(SECOND_PW)).status).toBe(202);
    expect(inbox.length).toBe(2);

    // The inbox owner enters the latest code with the password they chose.
    const res = await verify({ code: latestCode(), password: FIRST_PW });
    expect(res.status).toBe(200);
    expect(res.headers.get("set-cookie")).toMatch(/session/i);
    expect(userRow()?.email_verified).toBe(1);

    expect((await login(FIRST_PW)).status).toBe(200);
    expect((await login(SECOND_PW)).status).toBe(401);
  });

  it("sets the typed password even when it differs from the one at sign-up", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const res = await verify({ code: latestCode(), password: SECOND_PW });
    expect(res.status).toBe(200);
    expect((await login(SECOND_PW)).status).toBe(200);
    expect((await login(FIRST_PW)).status).toBe(401);
  });

  it("never changes the password of an account verified in the meantime", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const code = latestCode();
    // The address gets verified another way (e.g. signing in with a provider)
    // while the emailed code is still outstanding.
    sqlite.prepare(`UPDATE users SET email_verified = 1 WHERE email = ?`).run(EMAIL);
    const before = userRow();

    await verify({ code, password: SECOND_PW });
    expect(userRow()?.password_hash).toBe(before?.password_hash);
    expect((await login(FIRST_PW)).status).toBe(200);
    expect((await login(SECOND_PW)).status).toBe(401);
  });

  it("answers weak_password for a short one without using up the code", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const code = latestCode();
    const before = userRow();

    const weak = await verify({ code, password: "short" });
    expect(weak.status).toBe(400);
    expect(await weak.json()).toEqual({ error: "weak_password" });
    expect(weak.headers.get("set-cookie")).toBeNull();
    expect(userRow()).toEqual(before); // still unverified, password untouched

    // The same code still works with an acceptable password.
    expect((await verify({ code, password: FIRST_PW })).status).toBe(200);
    expect((await login(FIRST_PW)).status).toBe(200);
  });

  it("rejects a password that isn't a string or is over the sign-up maximum", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const code = latestCode();
    expect((await verify({ code, password: 12345678 })).status).toBe(400);
    expect((await verify({ code, password: "x".repeat(201) })).status).toBe(400);
    expect(userRow()?.email_verified).toBe(0);
  });

  it("a wrong code changes nothing, password or not", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const wrong = latestCode() === "000000" ? "111111" : "000000";
    const before = userRow();
    const res = await verify({ code: wrong, password: SECOND_PW });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_code" });
    expect(userRow()).toEqual(before);
  });
});

describe("verify without a password (unchanged)", () => {
  it("verifies with the code alone and keeps the sign-up password", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    const res = await verify({ code: latestCode() });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ email: EMAIL });
    expect(res.headers.get("set-cookie")).toMatch(/session/i);
    expect(userRow()?.email_verified).toBe(1);
    expect((await login(FIRST_PW)).status).toBe(200);
  });

  it("still answers invalid_code and invalid_input as before", async () => {
    expect((await signup(FIRST_PW)).status).toBe(202);
    expect((await verify({ code: "12ab56" })).status).toBe(400);
    const wrong = latestCode() === "000000" ? "111111" : "000000";
    const res = await verify({ code: wrong });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_code" });
  });
});
