import { describe, it, expect, afterEach, vi } from "vitest";
import { shreemaruti } from "@/carriers/shreemaruti";
import { detectCarriers } from "@/carriers/detect";
import { getCarrier } from "@/carriers/registry";
import { formatEventTime } from "@/lib/dates";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// delivered.json is a real reply (Vadodara -> Bengaluru) with every name,
// phone number, POD link and the sender's address replaced.
describe("shree maruti parser", () => {
  it("parses a real delivered reply, oldest first", async () => {
    const spy = stubFetch([{ body: fixture("shreemaruti", "delivered.json") }]);
    const r = await shreemaruti.track("26000000000001");

    expect(r.status).toBe("delivered");
    expect(r.origin).toBe("Vadodara");
    expect(r.destination).toBe("Bengaluru");
    expect(r.events[0].description).toBe("Order Has been Confirmed");
    expect(r.events[0].status).toBe("pending");
    expect(r.events[r.events.length - 1].description).toBe("Order has been delivered");
    expect(r.events.find((e) => e.status === "out_for_delivery")?.location).toBe("BENGALURU-MUTHANALLUR");

    expect(String(spy.mock.calls[0][0])).toBe("https://apis-hubops.innofulfill.com/tracking/v2/26000000000001");
  });

  it("reads a just-booked parcel as pending, not picked up", async () => {
    // Real shape of a fresh booking: confirmed + ready for dispatch, same moment.
    const scan = (status: string, category: string, subcategory: string) => ({
      status, event: "", location: "MUMBAI", statusTimestamp: 1796910540000, category, subcategory,
    });
    stubFetch([{ body: JSON.stringify({
      orderInformation: { sourceLocation: { city: "MUMBAI" }, destinationLocation: { city: "PUDUCHERRY" } },
      statuses: [
        scan("READY_FOR_DISPATCH", "READY_FOR_DISPATCH", "Order is ready to be dispatched"),
        scan("order_confirmed", "ORDER_CONFIRMED", "Order Has been Confirmed"),
      ],
    }) }]);
    const r = await shreemaruti.track("26000000000002");
    expect(r.status).toBe("pending");
    expect(r.events.map((e) => e.status)).toEqual(["pending", "pending"]);
  });

  it("reads uncategorised text: ready is pending, a confirmed pickup is picked up", async () => {
    const scan = (status: string, subcategory: string, ms: number) => ({ status, event: "", location: "MUMBAI", statusTimestamp: ms, category: "", subcategory });
    stubFetch([{ body: JSON.stringify({ statuses: [
      scan("picked_up", "Shipment picked up, pickup confirmed", 1796920000000),
      scan("ready", "Ready to be picked up", 1796910000000),
    ] }) }]);
    const r = await shreemaruti.track("26000000000003");
    expect(r.events.map((e) => e.status)).toEqual(["pending", "picked_up"]);
  });

  it("reads uncategorised 'Pickup scheduled' text as pending", async () => {
    stubFetch([{ body: JSON.stringify({ statuses: [{ status: "pickup_scheduled", event: "", location: "MUMBAI", statusTimestamp: 1796910000000, category: "", subcategory: "Pickup scheduled" }] }) }]);
    const r = await shreemaruti.track("26000000000004");
    expect(r.status).toBe("pending");
  });

  it("reads uncategorised 'Return pickup scheduled' as returned, not pending", async () => {
    stubFetch([{ body: JSON.stringify({ statuses: [{ status: "rto_pickup", event: "", location: "MUMBAI", statusTimestamp: 1796910000000, category: "", subcategory: "Return pickup scheduled" }] }) }]);
    const r = await shreemaruti.track("26000000000005");
    expect(r.status).toBe("returned");
  });

  it("shows epoch-ms scan times in IST", async () => {
    stubFetch([{ body: fixture("shreemaruti", "delivered.json") }]);
    const r = await shreemaruti.track("26000000000001");
    const last = r.events[r.events.length - 1];
    // statusTimestamp 1783501547000 = 2026-07-08 09:05:47 UTC = 14:35 IST.
    expect(last.timestamp).toBe("08 Jul 2026 14:35");
    expect(formatEventTime(last.timestamp)).toBe("8 Jul 2026, 2:35 pm IST");
  });

  it("collapses the same scan logged under two status codes", async () => {
    stubFetch([{ body: fixture("shreemaruti", "delivered.json") }]);
    const r = await shreemaruti.track("26000000000001");
    const keys = r.events.map((e) => `${e.timestamp}|${e.description}|${e.location}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("never exposes names, phones, POD links or the sender's address", async () => {
    stubFetch([{ body: fixture("shreemaruti", "delivered.json") }]);
    const out = JSON.stringify(await shreemaruti.track("26000000000001"));
    expect(out).not.toMatch(/Sender Name|Receiver Name|Agent Name|9000000|pod\.jpg|Sample Complex|390007/);
    // The address-only booking scan falls back to the origin city.
    expect(out).toContain('"location":"Vadodara"');
  });

  it("maps an empty array to not_found", async () => {
    stubFetch([{ body: fixture("shreemaruti", "notfound.json") }]);
    await expect(shreemaruti.track("26090201261096")).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats malformed replies as upstream errors", async () => {
    for (const body of ["<html>", JSON.stringify({ statuses: [null] }), JSON.stringify({ statuses: [{ status: 7 }] }), JSON.stringify({ statuses: [{ statusTimestamp: "x" }] })]) {
      stubFetch([{ body }]);
      await expect(shreemaruti.track("26000000000001")).rejects.toMatchObject({ code: "upstream_error" });
    }
  });

  it("rejects non-AWB input before any fetch", async () => {
    const spy = stubFetch([{ body: "[]" }]);
    for (const bad of ["click evil.com", "1234", "A2600210011633"]) {
      await expect(shreemaruti.track(bad)).rejects.toMatchObject({ code: "invalid_input" });
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("is registered and auto-detected for 14-digit AWBs", () => {
    expect(getCarrier("shreemaruti")?.name).toBe("Shree Maruti Courier");
    expect(detectCarriers("26090201261096")).toContain("shreemaruti");
  });
});
