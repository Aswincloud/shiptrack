import { afterEach, describe, expect, it, vi } from "vitest";
import { headline, meaning, routeOf, shortTime, stopsOf, tidyPlace, toneOf } from "@/lib/journey";
import type { ShipmentStatus, TrackingEvent } from "@/carriers/types";
import { getCarrier } from "@/carriers/registry";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const ev = (description: string, location?: string, timestamp = "14 Dec 2026 10:00"): TrackingEvent => ({ timestamp, status: "in_transit", description, location });
const ship = (status: ShipmentStatus, events: TrackingEvent[], destination?: string) => ({ status, events, destination });
const line = (s: Parameters<typeof routeOf>[0]) => routeOf(s).map((n) => `${n.name}${n.state === "here" ? "*" : n.state === "next" ? "?" : ""}`).join(" > ");

describe("tidyPlace", () => {
  it.each([
    ["KARNAL, HARYANA, 132001", "Karnal"],
    ["MUMBAI CHAKALA HUB", "Mumbai Chakala hub"],
    ["Pondicherry hub, TN", "Pondicherry hub"],
    ["Viluppuram_Pallithennal_P (Tamil Nadu)", "Viluppuram Pallithennal"],
    ["Hyderabad Dartplus H", "Hyderabad Dartplus"],
    ["BENGALURU-MUTHANALLUR", "Bengaluru Muthanallur"],
    ["BENGALURU HSR HUB", "Bengaluru HSR hub"],
    ["MEPZ, TN", "MEPZ"],
    ["KARUR, TN", "Karur"],
    ["KArur, TN", "KArur"],
    ["DELHI", "Delhi"],
    ["SECTOR-62", "Sector 62"],
    ["ARIYUR, TN", "Ariyur"],
    ["Selaqui SO, 248011", "Selaqui SO"],
    ["Namakkal hub, TN -to- Pondicherry hub, TN", "Namakkal hub"],
    ["Chennai hub, TN → Pondicherry hub, TN", "Chennai hub"],
  ])("%j -> %j", (raw, want) => expect(tidyPlace(raw)).toBe(want));
  it("gives nothing for blanks and internal codes", () => {
    for (const raw of [undefined, "", "  ", "TNPDY-TUV", "TNPDY", "TNNMK-RS2", "KLCOK", "KABLR", "605110", "-"]) expect(tidyPlace(raw), String(raw)).toBeUndefined();
  });
});

describe("headline never puts a parcel somewhere the scans don't", () => {
  it("a TPC despatch is on the way, not there", () => {
    const s = ship("in_transit", [ev("Received at Chennai", "Chennai"), ev("Despatched to Ahmedabad", "Ahmedabad")]);
    expect(headline(s)).toBe("On the way to Ahmedabad");
    expect(line(s)).toBe("Chennai* > Ahmedabad? > Delivery?");
    expect(routeOf(s)[0].left).toBe(true);
    expect(stopsOf(s.events)).toHaveLength(1);
  });
  it("ST Courier's route text names the next hub", () => {
    expect(headline(ship("in_transit", [ev("Processed & Forwarded to Hub", "Namakkal hub, TN -to- Pondicherry hub, TN")]))).toBe("On the way to the Pondicherry hub");
  });
  it.each<[ShipmentStatus, TrackingEvent[], string]>([
    ["in_transit", [ev("Shipment Arrived At Hub", "Pondicherry Mini Hub")], "It’s at the Pondicherry Mini hub"],
    ["in_transit", [ev("Shipment Arrived", "Puducherry")], "It’s in Puducherry"],
    ["in_transit", [ev("Departed facility", "CHENNAI, TAMIL NADU, 600124")], "On the way from Chennai"],
    ["in_transit", [ev("In Transit", "Chennai")], "On the way, last seen in Chennai"],
    ["in_transit", [ev("Departed facility")], "On the way"],
    ["in_transit", [ev("Network Delay, Will Impact Delivery", "Chennai")], "On the way, but running late"],
    ["in_transit", [ev("Call placed to consignee", "Chennai")], "Call placed to consignee"],
    ["delivered", [{ ...ev("Delivered", "Pondicherry hub, TN"), status: "delivered" }], "Delivered in Pondicherry"],
    ["delivered", [ev("Delivered to consignee")], "Delivered"],
    ["out_for_delivery", [ev("Out for Delivery", "THIRUVANDAR KOIL, TN")], "Out for delivery in Thiruvandar Koil"],
    ["picked_up", [ev("Shipment Picked Up", "Viman Nagar")], "Picked up in Viman Nagar"],
    ["exception", [ev("UD - for Consignee Rescheduled Delivery", "Chennai")], "Delivery rescheduled"],
    ["returned", [ev("RTO Delivered", "Chennai")], "Returned to sender"],
    ["unknown", [ev("SHIPMENT SHORTAGE", "Chennai")], "Shipment shortage"],
    ["unknown", [], "Update received"],
  ])("%s %j", (status, events, want) => expect(headline(ship(status, events))).toBe(want));
  it("doesn't add a place to words that already have it", async () => {
    stubFetch([{ body: fixture("akr", "booked.json") }]);
    const r = await getCarrier("akr")!.track("A3983104");
    expect(headline(r)).toBe("Present at Chennai Thousand Lights");
    expect(headline(ship("picked_up", [ev("Booked", "Chennai")]))).toBe("Booked in Chennai");
  });
  it("doesn't carry an old place into a claim about now", () => {
    const left = ev("Departed facility", "Chennai");
    expect(headline(ship("in_transit", [left, ev("Arrived at facility")]))).toBe("On the way, last seen in Chennai");
    expect(routeOf(ship("in_transit", [left, ev("Arrived at facility")]))[0].left).toBe(true);
    const bare = { ...ev("Delivered to consignee"), status: "delivered" as const };
    expect(headline(ship("delivered", [left, bare]))).toBe("Delivered");
    // Out for delivery in a town, then delivered with no place: that town.
    expect(headline(ship("delivered", [left, { ...ev("Out for delivery", "Puducherry"), status: "out_for_delivery" }, bare]))).toBe("Delivered in Puducherry");
    expect(headline(ship("out_for_delivery", [left, { ...ev("Out for delivery"), status: "out_for_delivery" }]))).toBe("Out for delivery");
  });
  it("says 'Awaiting pickup' only when the courier does", () => {
    expect(headline(ship("pending", [ev("Shipping label created")]))).toBe("Label created");
    expect(headline(ship("pending", [ev("Pickup scheduled")]))).toBe("Awaiting pickup");
  });
});

describe("failed deliveries", () => {
  const out = { ...ev("Out for Delivery", "ARIYUR, TN"), status: "out_for_delivery" as const };
  const bad = (d = "UD - for Consignee Rescheduled Delivery") => ({ ...ev(d, "ARIYUR, TN"), status: "exception" as const });
  const said = (...events: TrackingEvent[]) => headline(ship("exception", events));
  it("counts the tries once there has been more than one", () => {
    expect(said(out, bad())).toBe("Delivery rescheduled");
    expect(said(out, bad(), out, bad())).toBe("Delivery failed 2 times");
    expect(said(out, bad(), out, bad(), out, bad(), out, bad())).toBe("Delivery failed 4 times");
  });
  it("counts several scans about one failure once", () => {
    expect(said(out, bad("Shipment not delivered"), bad("Consignee not available"))).toBe("Recipient unavailable");
  });
  it("leaves out problems from before it went out for delivery", () => {
    const pickup = { ...ev("Pickup rescheduled", "Pune"), status: "pending" as const };
    expect(said(pickup, out, bad("Delivery rescheduled"))).toBe("Delivery rescheduled");
    expect(said(bad("Shipment misrouted"), out, bad("Delivery rescheduled"))).toBe("Delivery rescheduled");
  });
  it("keeps a label that says why, and forgets the count when it moves again", () => {
    expect(said(out, bad(), out, bad("Consignee refused to accept"))).toBe("Refused by recipient");
    expect(headline(ship("out_for_delivery", [out, bad(), out, bad(), out]))).toBe("Out for delivery in Ariyur");
    expect(headline(ship("delivered", [out, bad(), out, bad(), out, { ...ev("Delivered", "ARIYUR, TN"), status: "delivered" }]))).toBe("Delivered in Ariyur");
  });
  it("explains only the wording it knows", () => {
    expect(meaning(bad())).toMatch(/courier says the receiver asked for another day/);
    for (const d of ["UD - Door Locked", "Delivery rescheduled", "Out for Delivery"]) expect(meaning(bad(d)), d).toBeUndefined();
    expect(meaning(undefined)).toBeUndefined();
  });
});

describe("routeOf", () => {
  it("ends at delivery, with the destination in between while it's still ahead", () => {
    const events = [ev("Shipment Picked Up", "Pune"), ev("Shipment Arrived", "Hyderabad Hub")];
    expect(line(ship("in_transit", events, "PONDICHERRY"))).toBe("Pune > Hyderabad* > Pondicherry? > Delivery?");
    expect(line(ship("delivered", [...events, ev("Delivered", "Puducherry")], "PONDICHERRY"))).toBe("Pune > Hyderabad > Puducherry > Delivered*");
    expect(line(ship("in_transit", [...events, ev("Arrived", "Puducherry")], "PONDICHERRY"))).toBe("Pune > Hyderabad > Puducherry* > Delivery?");
  });
  it("folds a long middle and never drops the start or the current stop", () => {
    const s = ship("in_transit", ["A1a", "B1b", "C1c", "D1d", "E1e"].map((p) => ev("Arrived", `Town ${p}`)));
    expect(line(s)).toBe("Town A1a > 3 stops > Town E1e* > Delivery?");
    expect(routeOf(s)[1].folded).toBe(3);
  });
  it("dates a stop from the first scan that names it", async () => {
    stubFetch([{ body: fixture("tpc", "delivered_with_summary.txt") }]);
    const r = await getCarrier("tpc")!.track("PON8334106");
    const named = r.events.find((e) => /^rec[ei]{2}ved at/i.test(e.description))!;
    expect(stopsOf(r.events)[0].seen).toBe(named);
    const label = ev("Shipping label created", undefined, "10 Dec 2026 09:00");
    const got = routeOf(ship("in_transit", [label, ev("Arrived", "Pune", "11 Dec 2026 10:00")]))[0];
    expect(shortTime(got.at!, new Date("2026-12-29"))).toBe("11 Dec, 10:00 am");
  });
  it("takes the delivery's date and place from the delivery scan, not later paperwork", () => {
    const done = (d: string, at: string | undefined, t: string) => ({ ...ev(d, at, t), status: "delivered" as const });
    const s = ship("delivered", [ev("Arrived", "Pune", "10 Dec 2026 09:00"), done("Delivered", "Puducherry", "14 Dec 2026 17:45"), done("POD uploaded", "Chennai hub", "16 Dec 2026 11:00")]);
    expect(headline(s)).toBe("Delivered in Puducherry");
    expect(shortTime(routeOf(s).at(-1)!.at!, new Date("2026-12-29"))).toBe("14 Dec, 5:45 pm");
  });
  it("gives no delivery date when only the courier's summary says delivered", () => {
    const s = ship("delivered", [ev("Arrived", "Chennai")]);
    expect(headline(s)).toBe("Delivered");
    expect(routeOf(s).at(-1)).toEqual({ name: "Delivered", at: undefined, state: "here" });
  });
  it("draws the parcel on the road when the latest scan names no place", () => {
    const left = ev("Departed facility", "Chennai");
    for (const status of ["out_for_delivery", "exception"] as const) {
      expect(routeOf(ship(status, [left, { ...ev("Out for delivery"), status }]))[0].left, status).toBe(true);
      expect(routeOf(ship(status, [left, { ...ev("Out for delivery", "Puducherry"), status }]))[1].left, status).toBeUndefined();
    }
  });
  it("shows no line without a named place, and no delivery ahead on a return", () => {
    expect(routeOf(ship("in_transit", [ev("In transit")], "Chennai"))).toEqual([]);
    expect(line(ship("returned", [ev("Return initiated", "Chennai")], "Pune"))).toBe("Chennai*");
  });
  it("ignores a destination that is only a code", () => {
    for (const code of ["TNPDY-TUV", "TNPDY"]) expect(line(ship("in_transit", [ev("Arrived", "Namakkal hub")], code)), code).toBe("Namakkal* > Delivery?");
  });
  it("takes the next stop from the scan when the destination is only a code", () => {
    const s = ship("in_transit", [ev("Consignment Booked", "RASIPURAM NEW BUS STAND, TN"), ev("Processed & Forwarded to Hub", "Namakkal hub, TN -to- Pondicherry hub, TN")], "TNPDY");
    expect(line(s)).toBe("Rasipuram New Bus Stand > Namakkal* > Pondicherry? > Delivery?");
    expect(routeOf(s)[1].left).toBe(true);
  });
  it("names the town, not ST Courier's van round", () => {
    const s = ship("in_transit", [ev("Processed & Forwarded to Hub", "Namakkal hub, TN -to- Pondicherry hub, TN"), ev("Processed & Forwarded to Service Center", "Pondicherry hub, TN -to- KOTTAKUPPAM -VAN DELIVERY, TN")], "TNPDY");
    expect(headline(s)).toBe("On the way to Kottakuppam");
    expect(line(s)).toBe("Namakkal > Pondicherry* > Kottakuppam? > Delivery?");
  });
});

it("groups scans without losing or reordering any, for every courier fixture", async () => {
  const samples: [string, string, string][] = [["tpc", "PON8334106", "in_transit.txt"], ["franchexpress", "22638510764", "delivered.json"], ["akr", "A3983104", "delivered.json"], ["shreemaruti", "26000000000001", "delivered.json"], ["amazon", "405123456789", "in_transit_utc.json"], ["bluedart", "77612345678", "delivered.html"], ["shiprocket", "77350805803", "delivered.html"], ["delhivery", "1234567890123", "public_delivered.json"], ["dtdc", "7X102384333", "pickup_rescheduled.html"], ["indiapost", "SH501530581IN", "delivered.json"]];
  for (const [c, n, f] of samples) {
    stubFetch([{ body: fixture(c, f) }]);
    const r = await getCarrier(c)!.track(n, { relayUrl: "https://r.example", relaySecret: "s" });
    expect(stopsOf(r.events).flatMap((s) => s.scans), c).toEqual(r.events);
    expect(headline(r), c).toMatch(/\S/);
    const route = routeOf(r);
    expect(route.length, c).toBeLessThanOrEqual(5);
    if (route.length) expect(route.filter((x) => x.state === "here"), c).toHaveLength(1);
    vi.unstubAllGlobals();
  }
});

it("gives each status a colour, and short Indian times", () => {
  expect([toneOf("delivered"), toneOf("exception"), toneOf("out_for_delivery"), toneOf("pending"), toneOf("unknown")]).toEqual(["done", "stuck", "moving", "waiting", "waiting"]);
  const now = new Date("2026-12-29T00:00:00Z");
  expect(shortTime(new Date("2026-12-14T12:15:00Z"), now)).toBe("14 Dec, 5:45 pm");
  expect(shortTime(new Date("2025-09-14T12:15:00Z"), now)).toBe("14 Sep 2025, 5:45 pm");
});
