import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import type { DatabaseSync } from "node:sqlite";
import { LIMITS, clientIp, ipv6Prefix64 } from "@/lib/rate-limit";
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
let sent: { to: string; headers?: Record<string, string> }[];

// A guest "notify me" request for a fresh shipment each time, so only the
// limits under test (not the duplicate check) decide the answer.
let seq = 0;
async function request(ip: string, email = `visitor${seq}@example.com`) {
  seq++;
  const req = new NextRequest("https://shiptrack.test/api/watches", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify({ email, carrier: "bluedart", trackingNumber: String(77600000000 + seq) }),
  });
  const res = await POST(req);
  return { status: res.status, body: (await res.json()) as { status?: string; error?: string } };
}

beforeEach(() => {
  const made = makeSqliteD1();
  sqlite = made.sqlite;
  env.DB = made.db;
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

describe("guest watch requests: per-visitor limit", () => {
  it("accepts a guest request and mails a confirmation link (no unsubscribe header on it)", async () => {
    const r = await request("203.0.113.7");
    expect(r).toEqual({ status: 201, body: { status: "pending_confirmation", id: expect.any(String) } });
    expect(sent).toHaveLength(1);
    expect(sent[0].headers).toBeUndefined();
  });

  it("stops one visitor at its own share, well short of the site-wide ceiling", async () => {
    for (let i = 0; i < LIMITS.guestWatchPerIp.max; i++) expect((await request("203.0.113.7")).status).toBe(201);
    const blocked = await request("203.0.113.7");
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toBe("rate_limited");
    expect(sent).toHaveLength(LIMITS.guestWatchPerIp.max);
    // Nothing was written for the refused request.
    expect((sqlite.prepare(`SELECT COUNT(*) AS n FROM watches`).get() as { n: number }).n).toBe(LIMITS.guestWatchPerIp.max);
  });

  it("leaves other visitors unaffected", async () => {
    for (let i = 0; i <= LIMITS.guestWatchPerIp.max; i++) await request("203.0.113.7");
    expect((await request("198.51.100.9")).status).toBe(201);
  });

  it("counts every address in one IPv6 /64 as the same visitor", async () => {
    for (let i = 0; i < LIMITS.guestWatchPerIp.max; i++) {
      expect((await request(`2001:db8:aa:bb::${(i + 1).toString(16)}`)).status).toBe(201);
    }
    expect((await request("2001:db8:aa:bb:ffff:ffff:ffff:ffff")).status).toBe(429);
    // A different /64 is a different visitor.
    expect((await request("2001:db8:aa:bc::1")).status).toBe(201);
  });

  it("spends the budget on a repeat request too, so the duplicate answer can't be probed without limit", async () => {
    await request("203.0.113.7", "same@example.com");
    seq--; // same shipment again
    const dup = await request("203.0.113.7", "same@example.com");
    expect(dup.status).toBe(200);
    const used = sqlite.prepare(`SELECT COUNT(*) AS n FROM rate_events WHERE key = 'guest-watch:ip:203.0.113.7'`).get() as { n: number };
    expect(used.n).toBe(2);
  });
});

describe("clientIp", () => {
  const ip = (v: string) => clientIp(new Request("https://x", { headers: { "cf-connecting-ip": v } }));

  it("returns IPv4 unchanged", () => {
    expect(ip("203.0.113.7")).toBe("203.0.113.7");
  });

  it("reduces IPv6 to its /64, however the address is written", () => {
    expect(ip("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(ip("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(ip("2001:db8:1:2::9")).toBe("2001:db8:1:2::/64");
    expect(ip("2001:db8::9")).toBe("2001:db8:0:0::/64");
    expect(ip("::1")).toBe("0:0:0:0::/64");
    expect(ip("2001:db8:1:2::")).toBe("2001:db8:1:2::/64");
  });

  it("never throws on odd input; it just uses the value as given", () => {
    expect(ipv6Prefix64("::ffff:203.0.113.7")).toBeNull();
    expect(ipv6Prefix64("1:2:3")).toBeNull();
    expect(ipv6Prefix64("1::2::3")).toBeNull();
    expect(ipv6Prefix64("1:2:3:4:5:6:7:8:9")).toBeNull();
    expect(ipv6Prefix64("g:h:i:j::")).toBeNull();
    expect(ip("::ffff:203.0.113.7")).toBe("::ffff:203.0.113.7");
    expect(clientIp(new Request("https://x"))).toBe("unknown");
  });
});
