import { describe, it, expect, afterEach, vi } from "vitest";
import { franchexpress } from "@/carriers/franchexpress";
import { detectCarriers } from "@/carriers/detect";
import { getCarrier } from "@/carriers/registry";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// in_transit.json is a real capture (names and addresses scrubbed);
// delivered/undelivered extend it in the same shape.
describe("franchexpress parser", () => {
  it("parses a real in-transit reply, scans oldest-first", async () => {
    const spy = stubFetch([{ body: fixture("franchexpress", "in_transit.json") }]);
    const r = await franchexpress.track("22638510764");

    expect(r.status).toBe("in_transit");
    expect(r.events.map((e) => e.description)).toEqual([
      "Consignment Booked",
      "Processed & Forwarded to Hub",
      "Received at Hub",
    ]);
    expect(r.events[0].status).toBe("picked_up");
    expect(r.events[0].timestamp).toBe("30 Nov 2026 22:21:33");
    expect(r.events[1].location).toBe("Chennai hub, TN → Pondicherry hub, TN");
    expect(r.origin).toBe("MEPZ, TN");

    const [url, init] = spy.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://franchexpress.com/proxy.php");
    expect(JSON.parse(String(init.body))).toEqual({ awb: "22638510764", captcha: "" });
  });

  it("never copies sender/recipient details into the result", async () => {
    stubFetch([{ body: fixture("franchexpress", "delivered.json") }]);
    const r = await franchexpress.track("22638510764");
    const out = JSON.stringify(r);
    expect(out).not.toMatch(/Sender Name|Recipient Name|600001|Delivery Staff|pod\.jpg/);
  });

  it("reads Out for Delivery then Delivered", async () => {
    stubFetch([{ body: fixture("franchexpress", "delivered.json") }]);
    const r = await franchexpress.track("22638510764");
    expect(r.status).toBe("delivered");
    expect(r.events.find((e) => e.description === "Out for Delivery")?.status).toBe("out_for_delivery");
    expect(r.events[r.events.length - 1].description).toBe("Delivered");
  });

  it("reads a 'UD - …' scan as a failed attempt", async () => {
    stubFetch([{ body: fixture("franchexpress", "undelivered.json") }]);
    const r = await franchexpress.track("22638510764");
    expect(r.status).toBe("exception");
  });

  it("maps {status:error} to not_found", async () => {
    stubFetch([{ body: fixture("franchexpress", "notfound.json") }]);
    await expect(franchexpress.track("99999999999")).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats a non-JSON page as an upstream error", async () => {
    stubFetch([{ body: "<html>maintenance</html>" }]);
    await expect(franchexpress.track("22638510764")).rejects.toMatchObject({ code: "upstream_error" });
  });

  it("treats a null scan entry as an upstream error, not a crash", async () => {
    for (const tracking of [[null], [{ trans_for: 7 }]]) {
      stubFetch([{ body: JSON.stringify({ status: "success", data: { dl_status_txt: "In Transit", tracking } }) }]);
      await expect(franchexpress.track("22638510764")).rejects.toMatchObject({ code: "upstream_error" });
    }
  });

  it("rejects free text before any fetch", async () => {
    const spy = stubFetch([{ body: "{}" }]);
    await expect(franchexpress.track("click evil.com")).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });

  it("is registered and auto-detected for 11-digit AWBs", () => {
    expect(getCarrier("franchexpress")?.name).toBe("Franch Express");
    expect(detectCarriers("22638510764")).toContain("franchexpress");
  });
});
