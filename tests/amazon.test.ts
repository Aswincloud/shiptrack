import { describe, it, expect, afterEach, vi } from "vitest";
import { amazon, amazonTimeToIso, amazonLegacyTime } from "@/carriers/amazon";
import { formatEventTime } from "@/lib/dates";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

describe("amazon parser", () => {
  it("parses nested JSON-string fields into a delivered result", async () => {
    stubFetch([{ body: fixture("amazon", "delivered.json") }]);
    const r = await amazon.track("405123456789");

    expect(r.status).toBe("delivered");
    expect(r.events).toHaveLength(5);
    expect(r.events[0].description).toBe("Shipping label created");
    expect(r.events[r.events.length - 1].description).toBe("Delivered");
    expect(r.estimatedDelivery).toBe("2026-10-07");
    // Location formatting "City, State, Postal"
    expect(r.events[r.events.length - 1].location).toMatch(/Pondicherry, PY, 605001/);
  });

  it("maps OutForDelivery to out_for_delivery, not delivered", async () => {
    stubFetch([{ body: fixture("amazon", "delivered.json") }]);
    const r = await amazon.track("405123456789");
    const ofd = r.events.find((e) => e.description === "Out for delivery");
    expect(ofd?.status).toBe("out_for_delivery");
  });

  // "delivered" completes the watch and emails that the parcel has arrived,
  // so a code that only mentions delivery must not be read as one.
  it("does not read an unfamiliar code that mentions delivery as delivered", async () => {
    const feed = (codes: (string | null)[], summary: string) => ({
      body: JSON.stringify({
        progressTracker: JSON.stringify({ summary: { status: summary, metadata: { trackingStatus: { stringValue: summary } } } }),
        eventHistory: JSON.stringify({
          eventHistory: codes.map((eventCode, i) => (eventCode === null ? null : { eventCode, eventTime: `2026-10-0${i + 1}T10:00:00Z` })),
        }),
      }),
    });
    stubFetch([feed(["PickupDone", "OutForDelivery", "DeliveryRescheduled"], "OUT_FOR_DELIVERY")]);
    const moved = await amazon.track("405123456789");
    expect(moved.status).toBe("out_for_delivery");
    expect(moved.events.map((e) => e.status)).not.toContain("delivered");

    stubFetch([feed(["PickupDone", "Departed", "Lost"], "IN_TRANSIT")]);
    expect((await amazon.track("405123456789")).status).toBe("exception");

    // Real deliveries still are, whatever is around the word.
    stubFetch([feed(["PickupDone", "OutForDelivery", "PackageDelivered"], "DELIVERED")]);
    expect((await amazon.track("405123456789")).status).toBe("delivered");

    // An entry that isn't an event is skipped, not a crash.
    stubFetch([feed(["PickupDone", null, "Departed"], "IN_TRANSIT")]);
    const partial = await amazon.track("405123456789");
    expect(partial.events).toHaveLength(2);
    expect(partial.status).toBe("in_transit");
  });

  it("treats TRACKING_ID_NOT_FOUND as not_found", async () => {
    stubFetch([{ body: fixture("amazon", "notfound.json") }]);
    await expect(amazon.track("405000000000")).rejects.toMatchObject({ code: "not_found" });
  });

  it("rejects a non-numeric ID before fetching", async () => {
    const spy = stubFetch([{ body: "" }]);
    await expect(amazon.track("ABC")).rejects.toMatchObject({ code: "invalid_input" });
    expect(spy).not.toHaveBeenCalled();
  });
});

// Amazon's real eventTime is a zone-less "Dec 2, 2026, 6:03:32 AM" in UTC.
// Read as IST (the default for zone-less carrier times) every scan showed
// 5h30m early.
describe("amazon times are UTC", () => {
  it("converts Amazon's zone-less strings to ISO UTC", () => {
    expect(amazonTimeToIso("Dec 2, 2026, 6:03:32 AM")).toBe("2026-12-02T06:03:32Z");
    expect(amazonTimeToIso("Dec 9, 2026, 6:29:00 PM")).toBe("2026-12-09T18:29:00Z");
    expect(amazonTimeToIso("Dec 2, 2026, 12:05:00 AM")).toBe("2026-12-02T00:05:00Z");
    expect(amazonTimeToIso("Dec 2, 2026, 12:05:00 PM")).toBe("2026-12-02T12:05:00Z");
    expect(amazonTimeToIso("2026-10-05T10:00:00Z")).toBe("2026-10-05T10:00:00Z"); // already ISO
  });

  it("shows a real-format scan in IST, 5h30m after Amazon's UTC string", async () => {
    stubFetch([{ body: fixture("amazon", "in_transit_utc.json") }]);
    const r = await amazon.track("405123456789");
    const pickup = r.events.find((e) => e.description === "Picked up")!;
    expect(pickup.timestamp).toBe("2026-12-02T06:03:32Z");
    expect(formatEventTime(pickup.timestamp)).toBe("2 Dec 2026, 11:33 am IST");
    // Promised "6:29 PM" UTC is 11:59 PM IST: the end of the promised day.
    expect(r.estimatedDelivery).toBe("2026-12-09T14:30:00Z");
    expect(r.events[r.events.length - 1].description).toBe("Departed facility");
  });

  it("reproduces the original string for the poller's one-time hash migration", () => {
    for (const s of ["Dec 2, 2026, 6:03:32 AM", "Dec 9, 2026, 6:29:00 PM", "Dec 2, 2026, 12:05:00 AM", "Jan 10, 2027, 12:00:00 PM"]) {
      expect(amazonLegacyTime(amazonTimeToIso(s)!)).toBe(s);
    }
  });
});
