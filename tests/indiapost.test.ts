import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import { indiapost } from "@/carriers/indiapost";
import { CarrierError } from "@/carriers/types";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const relayOpts = { relayUrl: "https://relay.example/", relaySecret: "s3cret" };

describe("indiapost parser (real relay JSON fixtures)", () => {
  it("parses a delivered article oldest-first with origin and destination", async () => {
    const spy = stubFetch([{ body: fixture("indiapost", "delivered.json") }]);
    const r = await indiapost.track("SH501530581IN", relayOpts);

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://relay.example/indiapost/track?article=SH501530581IN");
    expect((init.headers as Record<string, string>)["X-Relay-Secret"]).toBe("s3cret");

    expect(r.carrier).toBe("indiapost");
    expect(r.trackingNumber).toBe("SH501530581IN");
    expect(r.origin).toBe("Selaqui SO, 248011");
    expect(r.destination).toBe("Villiyanur SO, 605110");
    expect(r.status).toBe("delivered");
    expect(r.events.length).toBe(42);
    // Upstream is newest-first; the parser must flip it so events[last] is latest.
    const latest = r.events[r.events.length - 1];
    expect(latest.description).toBe("Item Delivered(Addressee)");
    expect(latest.location).toBe("Mangalam BO");
    expect(latest.rawCode).toBe("ITEM_DELIVERY");
    // ISO-with-Z stamps are IST wall time: reformat, never shift.
    expect(latest.timestamp).toBe("27 Oct 2026 14:15:48");
    expect(r.events[0].timestamp).toMatch(/13 Oct 2026/);
  });

  it("treats the null-details success response for an unknown article as not_found", async () => {
    stubFetch([{ body: fixture("indiapost", "notfound.json") }]);
    await expect(indiapost.track("SH999999999IN", relayOpts)).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<CarrierError>);
  });

  it("rejects malformed and WT-prefixed numbers before any fetch", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(indiapost.track("SH50153058IN", relayOpts)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(indiapost.track("WT501530581IN", relayOpts)).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("fails fast with not_configured when no relay is configured", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(indiapost.track("SH501530581IN")).rejects.toMatchObject({ code: "not_configured" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps a relay 401 (secret drift) to not_configured", async () => {
    stubFetch([{ body: "unauthorized\n", status: 401 }]);
    await expect(indiapost.track("SH501530581IN", relayOpts)).rejects.toMatchObject({ code: "not_configured" });
  });

  it("raises upstream_error on a non-JSON relay response", async () => {
    stubFetch([{ body: "<html>Oops</html>" }]);
    await expect(indiapost.track("SH501530581IN", relayOpts)).rejects.toMatchObject({ code: "upstream_error" });
  });
});
