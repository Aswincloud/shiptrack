import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import { tpc } from "@/carriers/tpc";
import { CarrierError } from "@/carriers/types";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("tpc parser (real mobile-feed fixtures)", () => {
  it("parses an in-transit consignment oldest-first with the latest scan last", async () => {
    stubFetch([{ body: fixture("tpc", "in_transit.txt") }]);
    const r = await tpc.track("PON7003911");

    expect(r.carrier).toBe("tpc");
    expect(r.events.length).toBeGreaterThan(0);
    // The feed is newest-first; the parser must flip it so events[last] is latest.
    const latest = r.events[r.events.length - 1];
    expect(latest.description).toMatch(/Despatched to Ahmedabad/i);
    expect(latest.location).toBe("Ahmedabad");
    expect(r.status).toBe("in_transit");
    // DD/MM/YYYY -> "10 Oct 2026 ..."
    expect(latest.timestamp).toMatch(/10 Oct 2026/);
  });

  it("reads a delivered feed as delivered", async () => {
    stubFetch([{ body: fixture("tpc", "delivered.txt") }]);
    const r = await tpc.track("PON0000001");
    expect(r.status).toBe("delivered");
    expect(r.events[r.events.length - 1].description).toMatch(/delivered/i);
  });

  it("parses the tpcglobe.com delivered feed, skipping its summary block", async () => {
    // Real capture: delivered consignments now open with "… is delivered at
    // Pune on Monday, … acknowledged with signature" before the header.
    const spy = stubFetch([{ body: fixture("tpc", "delivered_with_summary.txt") }]);
    const r = await tpc.track("PON7004407");

    expect(spy.mock.calls[0][0]).toMatch(/^https:\/\/www\.tpcglobe\.com\/TPCWebService\/TrackMobDe\.ashx\?podno=PON7004407$/);
    expect(r.status).toBe("delivered");
    const last = r.events[r.events.length - 1];
    expect(last.description).toMatch(/^Delivered/);
    expect(last.location).toBe("Pune");
    expect(r.events.some((e) => /is delivered at|acknowledged/i.test(e.description))).toBe(false);
  });

  it("reads an out-for-delivery feed as out_for_delivery", async () => {
    stubFetch([{ body: fixture("tpc", "out_for_delivery.txt") }]);
    const r = await tpc.track("PON7003482");
    expect(r.status).toBe("out_for_delivery");
  });

  it("treats a header-only feed (no scans) as not_found", async () => {
    stubFetch([{ body: fixture("tpc", "notfound.txt") }]);
    await expect(tpc.track("ZZZZ0000000")).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<CarrierError>);
  });

  it("rejects a malformed consignment number before any fetch", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(tpc.track("!!")).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("raises upstream_error when the body is not the TPC feed", async () => {
    stubFetch([{ body: "<html>Oops, something went wrong</html>" }]);
    await expect(tpc.track("PON7003911")).rejects.toMatchObject({ code: "upstream_error" });
  });
});

describe("tpc relay", () => {
  // TPC's feed only answers Indian ISP networks, so production fetches it
  // through tpc-relay on the operator's home server.
  const relayOpts = { tpcRelayUrl: "https://tpc-relay.example/", tpcRelaySecret: "s3cret" };

  it("fetches through the relay with the shared secret when configured", async () => {
    const spy = stubFetch([{ body: fixture("tpc", "delivered_with_summary.txt") }]);
    const r = await tpc.track("PON7004407", relayOpts);

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://tpc-relay.example/track?podno=PON7004407");
    expect((init.headers as Record<string, string>)["X-Relay-Secret"]).toBe("s3cret");
    expect(r.status).toBe("delivered");
    expect(r.raw).toMatchObject({ source: "mobile-feed-relay" });
  });

  it("reports a rejected secret as not_configured, not a TPC outage", async () => {
    stubFetch([{ status: 401, body: "unauthorized\n" }]);
    await expect(tpc.track("PON7004407", relayOpts)).rejects.toMatchObject({ code: "not_configured" });
  });

  it("reports relay/upstream failures as upstream_error", async () => {
    stubFetch([{ status: 504, body: "upstream unreachable\n" }]);
    await expect(tpc.track("PON7004407", relayOpts)).rejects.toMatchObject({ code: "upstream_error" });
  });

  it("calls TPC directly when the relay isn't fully configured", async () => {
    const spy = stubFetch([{ body: fixture("tpc", "delivered_with_summary.txt") }]);
    await tpc.track("PON7004407", { tpcRelayUrl: "https://tpc-relay.example" }); // no secret
    expect(spy.mock.calls[0][0]).toMatch(/^https:\/\/www\.tpcglobe\.com\//);
  });
});

describe("tpc misspelling", () => {
  // TPC's feed spells it "Recieved at …"; those scans used to map to unknown.
  it("reads 'Recieved at …' as in transit", async () => {
    // The misspelt scan alone, so carry-forward can't lend it an earlier status.
    const feed = "Forwarding Details :\r\n\r\n08/09/2026    Time : 10:29:00\r\nCity : Pune   WayNo : MMAA1\r\nActivity : Recieved at Pune - BRD\r\nPieces : 1   Weight : 0.1\r\n";
    stubFetch([{ body: feed }]);
    const r = await tpc.track("PON8334106");
    const rec = r.events.filter((e) => /^recieved/i.test(e.description));
    expect(rec.length).toBeGreaterThan(0);
    for (const e of rec) expect(e.status).toBe("in_transit");
  });
});
