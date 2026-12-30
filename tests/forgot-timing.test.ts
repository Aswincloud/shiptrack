import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import { makeSqliteD1 } from "./sqlite-d1";

const SITE = "https://shiptrack.test";
const env: Record<string, unknown> = {
  TOKEN_SECRET: "test-secret-not-a-real-one",
  RESEND_API_KEY: "test",
  RESEND_FROM: "ShipTrack <alerts@shiptrack.test>",
  APP_URL: SITE,
};
let background: Promise<unknown>[];
let withWorkerContext: boolean;
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: () => (withWorkerContext ? { env, ctx: { waitUntil: (p: Promise<unknown>) => void background.push(p) } } : { env }),
}));

import { POST as forgot } from "@/app/api/auth/forgot/route";

let sqlite: DatabaseSync;
let sent: { to: string }[];
let releaseMail: () => void;

const ask = (email: string) =>
  forgot(
    new NextRequest(`${SITE}/api/auth/forgot`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "shiptrack.test", "cf-connecting-ip": "203.0.113.7" },
      body: JSON.stringify({ email }),
    }),
  );

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
  sqlite.prepare(`INSERT INTO users (id, email, password_hash, email_verified, created_at) VALUES ('u1', 'owner@example.com', 'x', 1, 0)`).run();
  background = [];
  withWorkerContext = true;
  sent = [];
  // A mail provider that doesn't answer until the test lets it.
  const gate = new Promise<void>((resolve) => (releaseMail = resolve));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: { body: string }) => {
      await gate;
      sent.push(JSON.parse(init.body));
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

// The reply is the same for a registered and an unknown address. If it also
// waited for the email, how long it took would tell the two apart.
describe("asking for a password reset", () => {
  it("answers a registered address without waiting for the email", async () => {
    // Resolves although the mail provider has not answered yet.
    const res = await ask("owner@example.com");
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(0);
    expect(background).toHaveLength(1);

    releaseMail();
    await Promise.all(background);
    expect(sent.map((m) => m.to)).toEqual(["owner@example.com"]);
  });

  it("gives an unknown address the same reply, with nothing left to do", async () => {
    const res = await ask("nobody@example.com");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(background).toHaveLength(0);
    releaseMail();
    expect(sent).toHaveLength(0);
  });

  it("still sends, before answering, where there is no Worker to keep alive", async () => {
    withWorkerContext = false;
    releaseMail();
    expect((await ask("owner@example.com")).status).toBe(200);
    expect(sent.map((m) => m.to)).toEqual(["owner@example.com"]);
  });
});
