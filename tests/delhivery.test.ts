import { describe, it, expect, afterEach, vi } from "vitest";
import { delhivery } from "@/carriers/delhivery";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("delhivery manifested", () => {
  // "Manifested" is the seller creating the shipment (next state: "Not
  // Picked"). It used to read as picked_up and send a false "picked up".
  it("reads a Manifested-only shipment as pending, not picked up", async () => {
    const body = {
      statusCode: 200,
      data: [{
        awb: "1234567890124",
        destination: "Pondicherry",
        status: { status: "Manifested", statusType: "UD", statusDateTime: "2026-12-13T10:00:00" },
        trackingStates: [{ label: "Order Placed", scans: [{ scan: "Manifested", scanType: "UD", scannedLocation: "Bangalore", scanDateTime: "2026-12-13T10:00:00", scanNslRemark: "Shipment manifested" }] }],
      }],
    };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await delhivery.track("1234567890124");
    expect(r.events[0].status).toBe("pending");
    expect(r.status).toBe("pending");
  });
});

describe("delhivery manifestation failed", () => {
  it("keeps a failed manifest an exception", async () => {
    const body = { statusCode: 200, data: [{ awb: "1234567890125", status: { status: "Manifestation failed", statusType: "UD", statusDateTime: "2026-12-13T10:00:00" },
      trackingStates: [{ label: "x", scans: [{ scan: "Manifestation failed", scanType: "UD", scannedLocation: "Bangalore", scanDateTime: "2026-12-13T10:00:00", scanNslRemark: "Manifestation failed" }] }] }] };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await delhivery.track("1234567890125");
    expect(r.events[0].status).toBe("exception");
  });
});

describe("delhivery waiting for pickup", () => {
  // Real shape (Dec 2026): a manifested heavy parcel nobody has collected.
  // The summary says WAITING_PICKUP, which used to read as picked_up because
  // it contains "pickup".
  it("reads WAITING_PICKUP as pending, not picked up", async () => {
    const body = { statusCode: 200, data: [{
      awb: "4923311000102", destination: "URUVAIYAR", productType: "Heavy", hqStatus: "Manifested",
      status: { status: "WAITING_PICKUP", statusDateTime: "2026-12-15T19:51:42.813000", statusType: "UD", instructions: "Shipment details manifested" },
      trackingStates: [{ label: "Pick up Pending", date: "", scanDateTime: "", scans: [
        { scan: "Manifested", scanType: "UD", scanDateTime: "", scannedLocation: "Mumbai_Chinchpokli_C (Maharashtra)", scanNslRemark: "Order received for delivery" },
      ] }],
    }] };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await delhivery.track("4923311000102");
    expect(r.status).toBe("pending");
    expect(r.events.map((e) => e.status)).toEqual(["pending", "pending"]);
  });

  it.each(["WAITING_FOR_PICKUP", "Waiting Pickup", "waiting for pickup"])("reads summary %j as pending", async (code) => {
    const body = { statusCode: 200, data: [{
      awb: "4923311000102", destination: "URUVAIYAR",
      status: { status: code, statusDateTime: "2026-12-16T16:03:34", statusType: "UD" },
      trackingStates: [],
    }] };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await delhivery.track("4923311000102");
    expect(r.status).toBe("pending");
  });
});

describe("delhivery parser", () => {
  it("parses the public feed (no token) into a delivered result", async () => {
    stubFetch([{ body: fixture("delhivery", "public_delivered.json") }]);
    const r = await delhivery.track("1234567890123");

    expect(r.status).toBe("delivered");
    expect(r.destination).toBe("Pondicherry");
    expect(r.estimatedDelivery).toMatch(/07 Oct 2026/);
    // trackingStates scans + the dated top-level status = newest event last.
    expect(r.events[0].description).toMatch(/Pickup|picked/i);
    expect(r.events[r.events.length - 1].description).toMatch(/Delivered/i);
  });

  it("skips entries that aren't states or scans instead of failing the lookup", async () => {
    const feed = JSON.parse(fixture("delhivery", "public_delivered.json")) as { data: { trackingStates: unknown[]; status: unknown }[] };
    stubFetch([{ body: JSON.stringify(feed) }]);
    const clean = await delhivery.track("12345678901234");

    feed.data[0].trackingStates.unshift(null, { scans: [null, "oops"] }, { scans: "none" });
    stubFetch([{ body: JSON.stringify(feed) }]);
    const r = await delhivery.track("12345678901234");
    expect(r.status).toBe("delivered");
    expect(r.events).toEqual(clean.events);

    // A summary whose fields aren't text is no status, not a crash.
    feed.data[0].status = { statusType: 5, status: 5, statusDateTime: "2026-10-07T12:15:00" };
    stubFetch([{ body: JSON.stringify(feed) }]);
    const odd = await delhivery.track("12345678901234");
    expect(odd.events.length).toBeGreaterThan(0);
    expect(odd.events.every((e) => typeof e.description === "string")).toBe(true);
  });

  it("reports a reply whose data isn't a list as unreadable", async () => {
    stubFetch([{ body: JSON.stringify({ data: "oops" }) }]);
    await expect(delhivery.track("12345678901234")).rejects.toMatchObject({ code: "upstream_error" });
  });

  it("treats an empty data array as not_found", async () => {
    stubFetch([{ body: fixture("delhivery", "public_notfound.json") }]);
    await expect(delhivery.track("0000000000000")).rejects.toMatchObject({ code: "not_found" });
  });

  it("uses the account API when a token is given", async () => {
    const spy = stubFetch([{ body: fixture("delhivery", "account_delivered.json") }]);
    const r = await delhivery.track("1234567890123", { delhiveryToken: "tok" });

    expect(r.status).toBe("delivered");
    expect(r.origin).toBe("Bangalore");
    expect(r.raw).toMatchObject({ source: "account-api" });
    // First call carries the Authorization header.
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("falls back to the public feed when the account token is rejected (401)", async () => {
    // First response 401 (token path returns null), second is the public feed.
    stubFetch([
      { status: 401, body: "" },
      { body: fixture("delhivery", "public_delivered.json") },
    ]);
    const r = await delhivery.track("1234567890123", { delhiveryToken: "bad" });
    expect(r.status).toBe("delivered");
    expect(r.raw).toMatchObject({ source: "public" });
  });

  it("rejects a malformed waybill before fetching", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(delhivery.track("abc")).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("delhivery hub dispatch scans", () => {
  // A hub-to-hub "Dispatched" scan with no decisive status code must read as
  // in transit; only a last-leg phrase means out for delivery.
  it("reads a bare 'Dispatched' hub scan as in transit", async () => {
    const body = JSON.stringify({
      statusCode: 200,
      data: [{
        awb: "1234567890123",
        status: { status: "Dispatched", statusType: "UD", statusDateTime: "2026-10-16T10:00:00", instructions: "Dispatched to Chennai_Hub" },
        trackingStates: [{ label: "In Transit", scans: [{ scan: "Manifested", scanType: "UD", scannedLocation: "Bangalore", scanDateTime: "2026-10-15T10:00:00", scanNslRemark: "Shipment manifested" }] }],
      }],
    });
    stubFetch([{ body }]);
    const r = await delhivery.track("1234567890123");
    expect(r.status).toBe("in_transit");
  });
});
