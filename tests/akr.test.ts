import { describe, it, expect, afterEach, vi } from "vitest";
import { akr } from "@/carriers/akr";
import { detectCarriers } from "@/carriers/detect";
import { getCarrier } from "@/carriers/registry";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// booked.json is a real capture; delivered.json extends it in the same shape.
describe("akr parser", () => {
  it("parses a real just-booked reply", async () => {
    const spy = stubFetch([{ body: fixture("akr", "booked.json") }]);
    const r = await akr.track("a3983104");

    expect(r.trackingNumber).toBe("A3983104");
    expect(r.origin).toBe("Chennai Thousand Lights");
    expect(r.destination).toBe("Pondy Villiyanur");
    expect(r.events.map((e) => e.description)).toEqual([
      "Booked at Origin Station",
      "Present at Chennai Thousand Lights",
    ]);
    expect(r.events[0].timestamp).toBe("02 Dec 2026 11:25 AM");
    // Sitting at the booking station isn't "in transit" yet.
    expect(r.status).toBe("picked_up");

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://akrexpress.com/wp-admin/admin-ajax.php");
    expect(String(init.body)).toBe("action=akr_lr_track&lr_number=A3983104");
  });

  it("reads a delivered LR, oldest scan first", async () => {
    stubFetch([{ body: fixture("akr", "delivered.json") }]);
    const r = await akr.track("A3983104");
    expect(r.status).toBe("delivered");
    expect(r.events[0].description).toBe("Booked at Origin Station");
    expect(r.events.find((e) => e.description.startsWith("Dispatched"))?.status).toBe("in_transit");
    expect(r.events.find((e) => e.description.startsWith("Arrived"))?.status).toBe("in_transit");
    expect(r.events[r.events.length - 1].description).toBe("Delivered at Pondy Villiyanur");
  });

  it("maps HTTP 404 to not_found", async () => {
    stubFetch([{ body: fixture("akr", "notfound.json"), status: 404 }]);
    await expect(akr.track("Z9999999")).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats a malformed timeline entry as an upstream error", async () => {
    for (const data of [
      { statusLabel: "x", timeline: [null] },
      { statusLabel: "x", timeline: [{ title: 7 }] },
      { statusLabel: 7, timeline: [] },
    ]) {
      stubFetch([{ body: JSON.stringify({ status: "success", data }) }]);
      await expect(akr.track("A3983104")).rejects.toMatchObject({ code: "upstream_error" });
    }
  });

  it("rejects numbers that aren't one letter + 6-7 digits before any fetch", async () => {
    const spy = stubFetch([{ body: "{}" }]);
    for (const bad of ["3983104", "AB398310", "A39831", "A398310412", "click evil.com"]) {
      await expect(akr.track(bad)).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("is registered and auto-detected", () => {
    expect(getCarrier("akr")?.name).toBe("AKR Express");
    expect(detectCarriers("A3983104")).toContain("akr");
    expect(detectCarriers("22638510764")).not.toContain("akr");
  });
});
