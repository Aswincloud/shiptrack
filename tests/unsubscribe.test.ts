import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import type { D1Database } from "@cloudflare/workers-types";
import { signToken } from "@/lib/tokens";
import { listUnsubscribeHeaders, statusChangeEmail, watchCreatedEmail } from "@/lib/email";
import { makeSqliteD1 } from "./sqlite-d1";

const SECRET = "test-secret-not-a-real-one";
const env: { DB?: D1Database; TOKEN_SECRET: string } = { TOKEN_SECRET: SECRET };
vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env }) }));

import { GET, POST } from "@/app/api/watches/unsubscribe/route";

let sqlite: DatabaseSync;

function watch(id: string, status: string, trackingNumber = "PON7003911") {
  sqlite
    .prepare(`INSERT INTO watches (id, email, carrier, tracking_number, status, created_at) VALUES (?, 'a@example.com', 'tpc', ?, ?, 1)`)
    .run(id, trackingNumber, status);
}
const statusOf = (id: string) => (sqlite.prepare(`SELECT status FROM watches WHERE id = ?`).get(id) as { status: string }).status;

async function call(method: "GET" | "POST", token: string | null, body?: string) {
  const url = `https://shiptrack.test/api/watches/unsubscribe${token === null ? "" : `?token=${encodeURIComponent(token)}`}`;
  const req = new NextRequest(url, {
    method,
    ...(body ? { body, headers: { "content-type": "application/x-www-form-urlencoded" } } : {}),
  });
  const res = await (method === "GET" ? GET(req) : POST(req));
  return { status: res.status, html: await res.text(), headers: res.headers };
}
const tokenFor = (id: string) => signToken(SECRET, id, "unsubscribe");

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
});

describe("unsubscribe link", () => {
  // The regression this file exists for: a mail scanner or link preview
  // fetching the URL must not end the alerts.
  it("GET shows a confirmation and leaves the watch active", async () => {
    watch("w1", "active");
    const token = await tokenFor("w1");
    const res = await call("GET", token);
    expect(res.status).toBe(200);
    expect(statusOf("w1")).toBe("active");
    expect(res.html).toContain(`<form method="post" action="/api/watches/unsubscribe?token=${encodeURIComponent(token)}">`);
    expect(res.html).toContain("PON7003911");
    expect(res.html).toContain("The Professional Couriers");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("stays a no-op however many times it is fetched", async () => {
    watch("w1", "pending");
    const token = await tokenFor("w1");
    for (let i = 0; i < 3; i++) await call("GET", token);
    expect(statusOf("w1")).toBe("pending");
  });

  it("POST from the page's button cancels the watch", async () => {
    watch("w1", "active");
    const res = await call("POST", await tokenFor("w1"));
    expect(res.status).toBe(200);
    expect(res.html).toContain("Alerts stopped");
    expect(statusOf("w1")).toBe("cancelled");
  });

  it("POST from a mail client's one-click button (RFC 8058) cancels the watch", async () => {
    watch("w1", "active");
    const res = await call("POST", await tokenFor("w1"), "List-Unsubscribe=One-Click");
    expect(res.status).toBe(200);
    expect(statusOf("w1")).toBe("cancelled");
  });

  it("is idempotent: a second POST still answers 200", async () => {
    watch("w1", "active");
    const token = await tokenFor("w1");
    await call("POST", token);
    const again = await call("POST", token);
    expect(again.status).toBe(200);
    expect(again.html).toContain("Alerts already stopped");
    // And the page no longer offers a button once there is nothing to stop.
    expect((await call("GET", token)).html).not.toContain("<form");
  });

  it("leaves a delivered watch 'completed' instead of relabelling it cancelled", async () => {
    watch("w1", "completed");
    const token = await tokenFor("w1");
    expect((await call("GET", token)).html).not.toContain("<form");
    const res = await call("POST", token);
    expect(res.status).toBe(200);
    expect(statusOf("w1")).toBe("completed");
  });

  it("rejects a missing, malformed or wrong-purpose token on both methods", async () => {
    watch("w1", "active");
    const confirmToken = await signToken(SECRET, "w1", "confirm");
    const forged = await signToken("another-secret", "w1", "unsubscribe");
    for (const method of ["GET", "POST"] as const) {
      expect((await call(method, null)).status).toBe(400);
      expect((await call(method, "not-a-token")).status).toBe(400);
      expect((await call(method, confirmToken)).status).toBe(400);
      expect((await call(method, forged)).status).toBe(400);
    }
    expect(statusOf("w1")).toBe("active");
  });

  it("answers 404, not 500, for a watch that has since been purged", async () => {
    const token = await tokenFor("gone");
    expect((await call("GET", token)).status).toBe(404);
    expect((await call("POST", token)).status).toBe(404);
  });

  it("escapes stored values and the token into the page", async () => {
    // Not reachable through the API (tracking numbers are format-checked), but
    // the page must not depend on that.
    watch("w1", "active", `<img src=x onerror=1>"'`);
    const res = await call("GET", await tokenFor("w1"));
    expect(res.html).not.toContain("<img");
    expect(res.html).toContain("&lt;img src=x onerror=1&gt;&quot;&#39;");
  });
});

describe("List-Unsubscribe headers", () => {
  it("builds the one-click pair for an https URL", () => {
    expect(listUnsubscribeHeaders("https://shiptrack.test/api/watches/unsubscribe?token=abc.def")).toEqual({
      "List-Unsubscribe": "<https://shiptrack.test/api/watches/unsubscribe?token=abc.def>",
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    });
  });

  it("sends none for a non-https URL or one that could break the header", () => {
    expect(listUnsubscribeHeaders(undefined)).toBeUndefined();
    expect(listUnsubscribeHeaders("http://localhost:3000/api/watches/unsubscribe?token=a")).toBeUndefined();
    expect(listUnsubscribeHeaders("https://x.test/a>,<mailto:evil@example.org")).toBeUndefined();
    expect(listUnsubscribeHeaders("https://x.test/a\r\nBcc: evil@example.org")).toBeUndefined();
    expect(listUnsubscribeHeaders("https://x.test/a b")).toBeUndefined();
  });

  it("the alert and watch-created templates carry their unsubscribe URL through to the sender", () => {
    const unsubscribeUrl = "https://shiptrack.test/api/watches/unsubscribe?token=t";
    const alert = statusChangeEmail({
      carrier: "stcourier",
      trackingNumber: "12345678901",
      oldStatus: "in_transit",
      newStatus: "delivered",
      description: "Delivered",
      unsubscribeUrl,
    });
    expect(alert.unsubscribeUrl).toBe(unsubscribeUrl);
    // Carrier shown by its real name, not a title-cased id ("Stcourier").
    expect(alert.html).toContain("ST Courier");
    expect(alert.html).not.toContain("Stcourier");
    // The button goes to the public tracking page, which a guest can open.
    expect(alert.html).toContain('href="https://shiptrack.aswincloud.com/track/stcourier/12345678901"');
    expect(alert.text).toContain("Track: https://shiptrack.aswincloud.com/track/stcourier/12345678901");
    const created = watchCreatedEmail({ appUrl: "https://shiptrack.test", carrier: "tpc", trackingNumber: "PON7003911", unsubscribeUrl });
    expect(created.unsubscribeUrl).toBe(unsubscribeUrl);
    expect(created.text).toContain("The Professional Couriers PON7003911");
  });
});
