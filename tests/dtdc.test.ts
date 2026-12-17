import { describe, it, expect, afterEach } from "vitest";
import { vi } from "vitest";
import { dtdc } from "@/carriers/dtdc";
import { CarrierError } from "@/carriers/types";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

const relayOpts = { relayUrl: "https://relay.example/", relaySecret: "s3cret" };

describe("dtdc parser (real trackshipment fixtures)", () => {
  it("parses a pickup-rescheduled AWB oldest-first with origin and destination", async () => {
    const spy = stubFetch([{ body: fixture("dtdc", "pickup_rescheduled.html") }]);
    const r = await dtdc.track("7X102384333", relayOpts);

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://relay.example/dtdc/track?awb=7X102384333");
    expect((init.headers as Record<string, string>)["X-Relay-Secret"]).toBe("s3cret");

    expect(r.carrier).toBe("dtdc");
    expect(r.trackingNumber).toBe("7X102384333");
    expect(r.origin).toBe("KOLKATA, 700013, INDIA");
    expect(r.destination).toBe("PONDICHERRY, 605110, INDIA");
    // The page is newest-first with one scan duplicated behind "show more";
    // the parser must flip and de-duplicate, leaving three distinct scans.
    expect(r.events.map((e) => e.description)).toEqual(["Pickup requested", "Pickup scheduled", "Pickup rescheduled"]);
    expect(r.events.map((e) => e.timestamp)).toEqual([
      "Dec 17, 2026 2:04PM",
      "Dec 17, 2026 2:04PM",
      "Dec 17, 2026 2:15PM",
    ]);
    // Not yet picked up: DTDC only says when the ETA will appear, so none is set.
    expect(r.status).toBe("pending");
    expect(r.estimatedDelivery).toBeUndefined();
  });

  it("treats DTDC's not-found page (HTTP 200, no active block) as not_found", async () => {
    stubFetch([{ body: fixture("dtdc", "notfound.html") }]);
    await expect(dtdc.track("7X999999999", relayOpts)).rejects.toMatchObject({
      code: "not_found",
    } satisfies Partial<CarrierError>);
  });

  it("rejects a digit-only number before any fetch - DTDC lookups cost a captcha solve", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(dtdc.track("12345678901", relayOpts)).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("fails fast with not_configured when no relay is configured", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(dtdc.track("7X102384333")).rejects.toMatchObject({ code: "not_configured" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("maps a relay 401 (secret drift) to not_configured", async () => {
    stubFetch([{ body: "unauthorized\n", status: 401 }]);
    await expect(dtdc.track("7X102384333", relayOpts)).rejects.toMatchObject({ code: "not_configured" });
  });

  it("accepts the legacy TPC_RELAY_* option spellings used in production", async () => {
    stubFetch([{ body: fixture("dtdc", "pickup_rescheduled.html") }]);
    const r = await dtdc.track("7x102384333", { tpcRelayUrl: "https://relay.example", tpcRelaySecret: "s3cret" });
    expect(r.status).toBe("pending");
  });

  it("raises upstream_error when the body is not a DTDC result page", async () => {
    stubFetch([{ body: "<html>Oops, something went wrong</html>" }]);
    await expect(dtdc.track("7X102384333", relayOpts)).rejects.toMatchObject({ code: "upstream_error" });
  });
});
