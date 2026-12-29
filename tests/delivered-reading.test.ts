import { describe, it, expect, afterEach, vi } from "vitest";
import { deliveryOutcome, isFailedAttempt } from "@/carriers/normalize";
import { carrierFetch, CarrierError, CARRIER_MAX_BODY_BYTES } from "@/carriers/types";
import { detectCarriers } from "@/carriers/detect";
import { delhivery } from "@/carriers/delhivery";
import { indiapost } from "@/carriers/indiapost";
import { stcourier } from "@/carriers/stcourier";
import { tpc } from "@/carriers/tpc";
import { parseCarrierDate, formatEta } from "@/lib/dates";
import { fixture, fixtureJson, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// "delivered" is terminal: the poller completes the watch and alerts stop. So
// reading it out of a scan that says something else ends a watch early.
describe("deliveryOutcome", () => {
  it("reads a delivery to the recipient as delivered", () => {
    for (const text of [
      "Delivered",
      "Shipment Delivered",
      "Item Delivered(Addressee)",
      "DELIVERED TO CONSIGNEE",
      "Delivered after 2 attempts",
      "Your shipment has been delivered",
    ]) {
      expect(deliveryOutcome(text), text).toBe("delivered");
    }
  });

  it("is not fooled by RTO or 'return' as a place or a name", () => {
    for (const text of ["Delivered - Area : RTO", "Delivered at Madurai RTO Office", "Delivered Successfully delivered at RTO Colony", "Delivered - Received by Returns Desk"]) {
      expect(deliveryOutcome(text), text).toBe("delivered");
    }
  });

  it("reads the end of a return as returned", () => {
    for (const text of ["RTO Delivered", "RTO - Delivered to shipper", "Shipment delivered back to shipper", "Returned and delivered to origin", "Return Delivered"]) {
      expect(deliveryOutcome(text), text).toBe("returned");
    }
  });

  it("does not read a delivery out of one that failed or hasn't happened", () => {
    for (const text of [
      "Undelivered",
      "Item Not Delivered - Door Locked",
      "Shipment could not be delivered",
      "Shipment will be delivered tomorrow",
      "Yet to be delivered",
      "Expected to be delivered by 20 Dec",
      "Shipment has not been delivered",
      "Out for delivery",
      "In transit",
    ]) {
      expect(deliveryOutcome(text), text).toBeNull();
    }
  });

  it("isFailedAttempt agrees", () => {
    expect(isFailedAttempt("Shipment could not be delivered")).toBe(true);
    expect(isFailedAttempt("Shipment cannot be delivered - address incomplete")).toBe(true);
    expect(isFailedAttempt("Shipment will be delivered tomorrow")).toBe(false);
    expect(isFailedAttempt("Delivered after 2 attempts")).toBe(false);
    expect(isFailedAttempt("RTO Delivered")).toBe(false);
  });
});

describe("carrier mappers", () => {
  type IndiaPost = { tracking_details: { event: string; eventcode: string; remarks: string }[] };

  it("India Post: 'Item Not Delivered' is an exception, not a delivery", async () => {
    const body = fixtureJson<IndiaPost>("indiapost", "delivered.json");
    // Newest-first upstream: replace the final delivery scan with a failed attempt.
    body.tracking_details[0] = { ...body.tracking_details[0], event: "Item Not Delivered - Door Locked", eventcode: "ITEM_NONDELIVERY", remarks: "Door Locked" };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await indiapost.track("SH501530581IN", { relayUrl: "https://relay.example/", relaySecret: "s" });
    expect(r.events[r.events.length - 1].status).toBe("exception");
    expect(r.status).toBe("exception");
  });

  it("India Post: a real delivery still reads delivered", async () => {
    stubFetch([{ body: fixture("indiapost", "delivered.json") }]);
    const r = await indiapost.track("SH501530581IN", { relayUrl: "https://relay.example/", relaySecret: "s" });
    expect(r.status).toBe("delivered");
  });

  it("Delhivery: a return that reached the seller (DL + RTO) is returned, not delivered", async () => {
    const body = {
      statusCode: 200,
      data: [{
        awb: "1234567890126",
        status: { status: "RTO", statusType: "DL", statusDateTime: "2026-12-13T10:00:00", instructions: "RTO delivered to origin" },
        trackingStates: [{ label: "Returned", scans: [{ scan: "RTO", scanType: "DL", scannedLocation: "Bangalore", scanDateTime: "2026-12-13T10:00:00", scanNslRemark: "RTO delivered to origin" }] }],
      }],
    };
    stubFetch([{ body: JSON.stringify(body) }]);
    const r = await delhivery.track("1234567890126");
    expect(r.status).toBe("returned");
  });

  it("Delhivery: an ordinary DL is still delivered", async () => {
    stubFetch([{ body: fixture("delhivery", "public_delivered.json") }]);
    expect((await delhivery.track("1234567890123")).status).toBe("delivered");
  });

  it("TPC: a delivered feed still reads delivered", async () => {
    stubFetch([{ body: fixture("tpc", "delivered.txt") }]);
    expect((await tpc.track("CHE123456789")).status).toBe("delivered");
  });

  it("ST Courier: two scans in the same minute keep their real order", async () => {
    // The page is newest-first. Put "Out for Delivery" in the same minute as
    // "Delivered", as happens when a counter delivery is scanned twice at once.
    const page = fixture("stcourier", "delivered.html").replace("Oct 07, 2026<br>08:00 AM", "Oct 07, 2026<br>01:20 PM");
    expect(page).not.toBe(fixture("stcourier", "delivered.html"));
    stubFetch([{ body: fixture("stcourier", "check_ok.json"), setCookie: ["ci_session=abc; path=/"] }, { body: page }]);
    const r = await stcourier.track("12345678901");
    const last = r.events[r.events.length - 1];
    expect(last.description).toBe("Delivered");
    expect(r.events[r.events.length - 2].description).toBe("Out for Delivery");
    expect(r.status).toBe("delivered");
  });

  it("auto-detect doesn't offer India Post a WT…IN number it would reject", () => {
    expect(detectCarriers("WT123456789IN")).not.toContain("indiapost");
    expect(detectCarriers("SH501530581IN")[0]).toBe("indiapost");
  });
});

describe("carrierFetch", () => {
  it("passes a timeout signal and returns the response", async () => {
    const spy = vi.fn(async (_url: string, _init?: RequestInit) => new Response("ok"));
    vi.stubGlobal("fetch", spy);
    const res = await carrierFetch("Blue Dart", "https://carrier.example/x", { method: "GET" });
    expect(await res.text()).toBe("ok");
    expect(spy.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
    expect(spy.mock.calls[0][1]?.method).toBe("GET");
  });

  it("turns a courier that never answers into an upstream_error", async () => {
    vi.stubGlobal(
      "fetch",
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () => reject(init.signal!.reason));
        }),
    );
    const err = await carrierFetch("Blue Dart", "https://carrier.example/x", {}, 20).catch((e) => e);
    expect(err).toBeInstanceOf(CarrierError);
    expect(err).toMatchObject({ code: "upstream_error", status: 504 });
  });

  it("hands back status, headers (every Set-Cookie) and body intact", async () => {
    const headers = new Headers({ "content-type": "application/json" });
    headers.append("set-cookie", "a=1; Path=/");
    headers.append("set-cookie", "b=2; Path=/");
    vi.stubGlobal("fetch", async () => new Response('{"ok":true}', { status: 404, headers }));
    const res = await carrierFetch("Ekart", "https://carrier.example/x");
    expect(res.status).toBe(404);
    expect(res.ok).toBe(false);
    expect(res.headers.getSetCookie()).toEqual(["a=1; Path=/", "b=2; Path=/"]);
    expect(await res.json()).toEqual({ ok: true });
  });

  it("refuses a response larger than the cap without reading it all", async () => {
    let sent = 0;
    const chunk = new Uint8Array(256 * 1024);
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
      },
    });
    vi.stubGlobal("fetch", async () => new Response(endless));
    await expect(carrierFetch("Blue Dart", "https://carrier.example/x")).rejects.toMatchObject({ code: "upstream_error", status: 502 });
    expect(sent).toBeLessThan(CARRIER_MAX_BODY_BYTES + 2 * 1024 * 1024);
  });

  it("wraps a timeout that fires while the body is still arriving", async () => {
    vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
      const stalled = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(10));
          init.signal!.addEventListener("abort", () => controller.error(init.signal!.reason));
        },
      });
      return new Response(stalled);
    });
    await expect(carrierFetch("Blue Dart", "https://carrier.example/x", {}, 20)).rejects.toMatchObject({ code: "upstream_error", status: 504 });
  });

  it("turns a network failure into an upstream_error", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(carrierFetch("Blue Dart", "https://carrier.example/x")).rejects.toMatchObject({ code: "upstream_error", status: 502 });
  });
});

describe("carrier dates", () => {
  it("reads a full month name (Blue Dart's expected-delivery date)", () => {
    expect(parseCarrierDate("09 October 2026")?.toISOString()).toBe("2026-10-08T18:30:00.000Z");
    expect(formatEta("09 October 2026")).toBe("9 Oct 2026");
    expect(parseCarrierDate("September 20, 2026 10:35 AM")?.toISOString()).toBe("2026-09-20T05:05:00.000Z");
  });

  it("still reads abbreviations, and rejects words that only start like a month", () => {
    expect(parseCarrierDate("08 Sep 2026 10:48:00")?.toISOString()).toBe("2026-09-08T05:18:00.000Z");
    expect(parseCarrierDate("08 Sept 2026")).not.toBeNull();
    expect(parseCarrierDate("09 Octopus 2026")).toBeNull();
  });

  // Rolled over, these would be shown as a real but different moment.
  it("returns null for a date or time that doesn't exist, so the carrier's own text is shown", () => {
    for (const raw of ["31-02-2026 10:00", "20-09-2026 25:61", "2026-13-01 10:00", "2026-02-30T10:00:00", "31 Apr 2026", "Feb 29, 2026, 9:00 AM", "00/09/2026", "20-09-2026 10:35:75"]) {
      expect(parseCarrierDate(raw), raw).toBeNull();
    }
    expect(formatEta("31-02-2026")).toBe("31-02-2026");
    // Real edge dates still parse: a leap day, the last minute of a month.
    expect(parseCarrierDate("29-02-2028 23:59")?.toISOString()).toBe("2028-02-29T18:29:00.000Z");
    expect(parseCarrierDate("31-12-2026 23:59:59")?.toISOString()).toBe("2026-12-31T18:29:59.000Z");
    expect(parseCarrierDate("Dec 2, 2026, 12:03:32 AM")?.toISOString()).toBe("2026-12-01T18:33:32.000Z");
  });

  it("reads fractional seconds on a zone-less timestamp", () => {
    expect(parseCarrierDate("2026-09-20 10:35:21.000")?.toISOString()).toBe("2026-09-20T05:05:21.000Z");
  });
});
