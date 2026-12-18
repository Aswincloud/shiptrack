import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { signToken } from "@/lib/tokens";
import { confirmSubject } from "@/lib/watch-confirm";
import { makeSqliteD1 } from "./sqlite-d1";

const SECRET = "test-secret-not-a-real-one";
const env: { DB?: D1Database; TOKEN_SECRET: string } = { TOKEN_SECRET: SECRET };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

import { GET, POST } from "@/app/api/watches/confirm/route";

let sqlite: DatabaseSync;

function watch(id: string, status: string, email = "Buyer@Example.com") {
  sqlite
    .prepare(`INSERT INTO watches (id, email, carrier, tracking_number, status, created_at) VALUES (?, ?, 'bluedart', '77612345678', ?, 1)`)
    .run(id, email, status);
}
const row = (id: string) => sqlite.prepare(`SELECT status, confirmed_at FROM watches WHERE id = ?`).get(id) as { status: string; confirmed_at: number | null };
const tokenFor = (id: string, email = "buyer@example.com", ttl = 3600) => signToken(SECRET, confirmSubject(id, email), "confirm", ttl);

async function call(method: "GET" | "POST", token: string | null) {
  const url = `https://shiptrack.test/api/watches/confirm${token === null ? "" : `?token=${encodeURIComponent(token)}`}`;
  const req = new NextRequest(url, { method });
  const res = await (method === "GET" ? GET(req) : POST(req));
  return { status: res.status, html: await res.text() };
}
/** The token the page's button would post, read back out of the form. */
function buttonToken(html: string): string {
  const m = html.match(/action="\/api\/watches\/confirm\?token=([^"]+)"/);
  if (!m) throw new Error("no confirm form in page");
  return decodeURIComponent(m[1]);
}

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
});

describe("watch confirmation link", () => {
  // The regression this file exists for: something other than the reader
  // fetching the link must not opt the address in.
  it("GET shows a button and leaves the watch pending, however often it is fetched", async () => {
    watch("w1", "pending");
    const token = await tokenFor("w1");
    for (let i = 0; i < 3; i++) {
      const res = await call("GET", token);
      expect(res.status).toBe(200);
      expect(res.html).toContain("Turn on alerts");
      expect(res.html).toContain("77612345678");
      expect(res.html).toContain("Blue Dart");
    }
    expect(row("w1")).toEqual({ status: "pending", confirmed_at: null });
  });

  it("pressing the page's button activates the watch", async () => {
    watch("w1", "pending");
    const page = await call("GET", await tokenFor("w1"));
    const res = await call("POST", buttonToken(page.html));
    expect(res.status).toBe(200);
    expect(res.html).toContain("Alerts enabled");
    expect(row("w1").status).toBe("active");
    expect(row("w1").confirmed_at).toBeGreaterThan(0);
  });

  it("says so, without a button, once the watch is active", async () => {
    watch("w1", "active");
    const token = await tokenFor("w1");
    const get = await call("GET", token);
    expect(get.html).toContain("Already active");
    expect(get.html).not.toContain("<form");
    expect((await call("POST", token)).status).toBe(200);
  });

  it("never revives a cancelled or completed watch", async () => {
    watch("gone", "cancelled");
    watch("done", "completed");
    for (const id of ["gone", "done"]) {
      const token = await tokenFor(id);
      expect((await call("GET", token)).html).not.toContain("<form");
      expect((await call("POST", token)).status).toBe(400);
    }
    expect(row("gone").status).toBe("cancelled");
    expect(row("done").status).toBe("completed");
  });

  it("refuses a link sent to an address the watch no longer points at", async () => {
    watch("w1", "pending", "someone-else@example.com");
    const token = await tokenFor("w1", "buyer@example.com");
    expect((await call("GET", token)).status).toBe(400);
    expect((await call("POST", token)).status).toBe(400);
    expect(row("w1").status).toBe("pending");
  });

  it("rejects missing, malformed, expired, wrong-purpose and old id-only tokens on both methods", async () => {
    watch("w1", "pending");
    const bad = [
      null,
      "not-a-token",
      await tokenFor("w1", "buyer@example.com", -10),
      await signToken(SECRET, "w1", "unsubscribe"),
      await signToken(SECRET, "w1", "confirm", 3600),
      await signToken("another-secret", confirmSubject("w1", "buyer@example.com"), "confirm", 3600),
    ];
    for (const method of ["GET", "POST"] as const) {
      for (const t of bad) expect((await call(method, t)).status).toBe(400);
    }
    expect(row("w1").status).toBe("pending");
  });

  it("answers 404 for a watch that no longer exists", async () => {
    const token = await tokenFor("nope");
    expect((await call("GET", token)).status).toBe(404);
    expect((await call("POST", token)).status).toBe(404);
  });
});
