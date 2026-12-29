import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { D1Database } from "@cloudflare/workers-types";
import { afterLoginPath, parcelCookie, parcelFrom, parcelFromCookie, withParcel } from "@/lib/after-login";
import { makeSqliteD1 } from "./sqlite-d1";

const state = vi.hoisted(() => ({ env: {} as Record<string, unknown>, broker: true, started: null as Response | null, legacyError: "" }));
vi.mock("@/lib/env", () => ({ getEnv: () => state.env, getEnvAsync: async () => state.env }));
vi.mock("@/lib/authpkg", () => ({
  brokerConfigured: () => state.broker,
  brokerStart: async () => ({ location: "https://auth.example/start", setCookie: "nonce=1; Path=/" }),
  verifyBrokerRelay: async () => ({ providerUserId: "g-1", email: "new@example.com", emailVerified: true }),
  clearBrokerNonceCookie: () => "nonce=; Max-Age=0",
  emailAllowedForSite: () => true,
  oauthConfig: () => ({}),
}));
vi.mock("@aswincloud/auth", async (original) => ({
  ...(await original<typeof import("@aswincloud/auth")>()),
  startOAuth: async () => state.started,
  handleOAuthCallback: async () => ({ ok: false, error: state.legacyError }),
  clearStateCookie: () => "state=; Max-Age=0",
}));

const { GET: start } = await import("@/app/api/auth/oauth/[provider]/start/route");
const { GET: callback } = await import("@/app/api/auth/oauth/[provider]/callback/route");

const q = (s: string) => new URLSearchParams(s);
const jar = (value?: string) => ({ get: () => (value === undefined ? undefined : { value }) });

describe("returning to the parcel after signing in", () => {
  it("goes back to the parcel, else to the dashboard", () => {
    expect(afterLoginPath(parcelFrom(q("carrier=tpc&tracking=pon8334106")))).toBe("/?carrier=tpc&tracking=PON8334106");
    expect(afterLoginPath(parcelFrom(q("")))).toBe("/dashboard");
    expect(withParcel("/verify?email=a%40b.c", { carrier: "akr", tracking: "A3983104" })).toBe(
      "/verify?email=a%40b.c&carrier=akr&tracking=A3983104",
    );
  });

  it("never yields anything but a path on this site", () => {
    for (const bad of [
      "carrier=https://evil.example&tracking=PON8334106",
      "carrier=//evil.example&tracking=PON8334106",
      "carrier=tpc&tracking=//evil.example",
      "carrier=tpc&tracking=PON8334106%0d%0aLocation:%20https://evil.example",
      "carrier=constructor&tracking=PON8334106",
      "carrier=auto&tracking=PON8334106",
      "next=https://evil.example",
    ]) {
      expect(afterLoginPath(parcelFrom(q(bad))), bad).toBe("/dashboard");
    }
  });

  it("round-trips through the cookie, and a tampered cookie is ignored", () => {
    const value = parcelCookie({ carrier: "tpc", tracking: "PON8334106" }).split(";")[0].split("=").slice(1).join("=");
    expect(parcelFromCookie(jar(value))).toEqual({ carrier: "tpc", tracking: "PON8334106" });
    expect(parcelFromCookie(jar(decodeURIComponent(value)))).toEqual({ carrier: "tpc", tracking: "PON8334106" });
    for (const bad of [undefined, "", "%", "https://evil.example", "carrier=tpc&tracking=//evil.example"]) {
      expect(parcelFromCookie(jar(bad))).toBeNull();
    }
  });
});

describe("OAuth round trip", () => {
  let db: D1Database;
  beforeEach(() => {
    db = makeSqliteD1().db;
    state.broker = true;
    state.env = { DB: db, TOKEN_SECRET: "x".repeat(32), APP_URL: "https://shiptrack.example" };
  });
  const ctx = { params: Promise.resolve({ provider: "google" }) };

  it("start remembers the parcel, or clears one left by an abandoned login", async () => {
    const withIt = await start(new NextRequest("https://shiptrack.example/api/auth/oauth/google/start?carrier=tpc&tracking=PON8334106"), ctx);
    expect(withIt.status).toBe(302);
    expect(withIt.headers.getSetCookie()).toHaveLength(2);
    expect(withIt.headers.getSetCookie()[1]).toMatch(/^shiptrack_after_login=carrier%3Dtpc.*HttpOnly; Secure; SameSite=Lax; Max-Age=600$/);
    const without = await start(new NextRequest("https://shiptrack.example/api/auth/oauth/google/start"), ctx);
    expect(without.headers.getSetCookie()[1]).toMatch(/^shiptrack_after_login=;.*Max-Age=0$/);
  });

  it("callback returns to the parcel and drops the cookie", async () => {
    const req = new NextRequest("https://shiptrack.example/api/auth/oauth/google/callback?relay=r", {
      headers: { cookie: parcelCookie({ carrier: "tpc", tracking: "PON8334106" }).split(";")[0] },
    });
    const res = await callback(req, ctx);
    expect(res.headers.get("location")).toBe("https://shiptrack.example/?carrier=tpc&tracking=PON8334106");
    const cookies = res.headers.getSetCookie();
    expect(cookies.some((c) => c.startsWith("shiptrack_after_login=;"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("shiptrack_session="))).toBe(true);
  });

  it("keeps the provider's redirect and state cookie when the site runs its own OAuth client", async () => {
    state.broker = false;
    state.started = new Response(null, { status: 302, headers: { Location: "https://provider.example/auth", "Set-Cookie": "state=signed; HttpOnly" } });
    const res = await start(new NextRequest("https://shiptrack.example/api/auth/oauth/google/start?carrier=tpc&tracking=PON8334106"), ctx);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("https://provider.example/auth");
    expect(res.headers.getSetCookie()).toEqual(["state=signed; HttpOnly", expect.stringMatching(/^shiptrack_after_login=carrier/)]);

    state.started = Response.json({ error: "not_configured" }, { status: 503 });
    const down = await start(new NextRequest("https://shiptrack.example/api/auth/oauth/google/start"), ctx);
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual({ error: "not_configured" });
  });

  it("a cancelled or failed login keeps the parcel in the login link", async () => {
    const cookie = parcelCookie({ carrier: "tpc", tracking: "PON8334106" }).split(";")[0];
    const fail = async (query: string, headers: Record<string, string>) =>
      callback(new NextRequest(`https://shiptrack.example/api/auth/oauth/google/callback${query}`, { headers }), ctx);
    const viaBroker = await fail("?relay_error=access_denied", { cookie });
    expect(viaBroker.headers.get("location")).toBe("https://shiptrack.example/login?oauth_error=access_denied&carrier=tpc&tracking=PON8334106");
    expect(viaBroker.headers.getSetCookie().some((c) => c.startsWith("shiptrack_after_login=;"))).toBe(true);
    state.broker = false;
    state.legacyError = "bad_state";
    expect((await fail("", { cookie })).headers.get("location")).toBe("https://shiptrack.example/login?oauth_error=bad_state&carrier=tpc&tracking=PON8334106");
    expect((await fail("", {})).headers.get("location")).toBe("https://shiptrack.example/login?oauth_error=bad_state");
  });

  it("callback without a parcel still goes to the dashboard", async () => {
    const res = await callback(new NextRequest("https://shiptrack.example/api/auth/oauth/google/callback?relay=r"), ctx);
    expect(res.headers.get("location")).toBe("https://shiptrack.example/dashboard");
  });
});
