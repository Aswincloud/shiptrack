import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShipmentStatus, TrackingEvent } from "@/carriers/types";
import { getCarrier } from "@/carriers/registry";
import { INDIA } from "@/lib/map/india";
import { landmarks, locate, mapRoute } from "@/lib/map/locate";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());
const at = (place: string, raw?: string) => {
  const t = locate(place, raw)?.town;
  return t && `${t.name}, ${t.state}`;
};
const ev = (location: string, description = "Shipment Arrived", status: ShipmentStatus = "in_transit"): TrackingEvent => ({ timestamp: "14 Dec 2026 10:00", status, description, location });
const draw = (status: ShipmentStatus, events: TrackingEvent[], destination?: string) =>
  mapRoute({ status, events, destination })?.points.map((p) => p.name + { past: "", here: "*", next: "?" }[p.state]).join(" > ");

describe("finding a stop on the map", () => {
  it.each([
    ["Pondicherry hub", undefined, "Puducherry, PY"],
    ["Pondicherry hub", "Pondicherry hub, TN -to- ARIYUR, TN", "Puducherry, PY"],
    ["Chennai Airport hub", undefined, "Chennai, TN"],
    ["Bengaluru HSR hub", undefined, "Bengaluru, KA"],
    ["Hyderabad Dartplus", undefined, "Hyderabad, TG"],
    ["New Delhi RS Tmo", undefined, "New Delhi, DL"],
    ["Karnal", "KARNAL, HARYANA, 132001", "Karnal, HR"],
    ["Namakkal hub", "Namakkal hub, TN -to- Pondicherry hub, TN", "Namakkal, TN"],
    ["Krishnagiri hub", undefined, "Krishnagiri, TN"], // once taken for Krishnanagar, 1,600 km off
    ["Aurangabad", "AURANGABAD, BIHAR", "Aurangabad, BR"],
    ["Aurangabad", undefined, "Aurangabad, MH"], // eleven times the size
  ])("%s (%s) is %s", (place, raw, want) => expect(at(place, raw)).toBe(want));

  it.each([
    ["Thiruvandar Koil", "THIRUVANDAR KOIL, TN"], // "Koil" is an old name of Aligarh, 1,800 km off
    ["Ariyur", "ARIYUR, TN"], // fourteen villages
    ["Salem Road", undefined],
    ["Bilaspur Road", undefined],
    ["Rajpura", "RAJPURA, TN"], // the one we know is in Punjab
    ["MEPZ", "MEPZ, TN"],
    ["constructor", undefined],
    ["", undefined],
  ])("%s (%s) is left out", (place, raw) => expect(at(place, raw)).toBeUndefined());
});

describe("the journey as points", () => {
  it("joins the towns, once each, up to where the parcel is", () => {
    const events = [ev("Viman Nagar"), ev("Pune Hub"), ev("Hyderabad Hub"), ev("CHENNAI AIRPORT HUB"), ev("Chromepet Hub"), ev("Pondicherry Mini Hub")];
    expect(draw("in_transit", events)).toMatch(/^Pune > Hyderabad > Chennai( > Chromepet)? > Puducherry\*$/);
  });
  it("marks nobody's place as 'here' when the parcel has left it, and shows where it's going", () => {
    const events = [ev("Namakkal hub, TN -to- Pondicherry hub, TN", "Processed & Forwarded to Hub")];
    expect(draw("in_transit", events)).toBe("Namakkal > Puducherry?");
  });
  it("says when the latest stop couldn't be placed, and doesn't put the parcel elsewhere", () => {
    const r = mapRoute({ status: "out_for_delivery", events: [ev("Namakkal hub, TN"), ev("Pondicherry hub, TN"), ev("THIRUVANDAR KOIL, TN", "Out for Delivery", "out_for_delivery")] })!;
    expect(r.missing).toBe("Thiruvandar Koil");
    expect(r.points.map((p) => p.state)).toEqual(["past", "past"]);
  });
  it("drops a small town that only a name puts far from the rest", () => {
    expect(locate("Rajpura")?.sure).toBe(false);
    expect(draw("in_transit", [ev("Chennai"), ev("Rajpura"), ev("Puducherry")])).toBe("Chennai > Puducherry*");
    expect(draw("in_transit", [ev("KARNAL, HARYANA"), ev("Rajpura"), ev("Delhi")])).toBe("Karnal > Rajpura > Delhi*");
  });
  it("knows a town by either name", () => {
    expect(draw("delivered", [ev("Chennai"), ev("Pondicherry Mini Hub", "Out For Delivery", "out_for_delivery"), ev("Puducherry", "Shipment Delivered", "delivered")])).toBe("Chennai > Puducherry*");
  });
  it("ends at the delivery, not where the paperwork went", () => {
    expect(draw("delivered", [ev("Chennai"), ev("Puducherry", "Delivered", "delivered"), ev("Chennai", "POD uploaded", "delivered")])).toBe("Chennai > Puducherry*");
  });
  it("draws nothing for one town, or none", () => {
    expect(draw("in_transit", [ev("Chennai Hub"), ev("Chennai Airport Hub")])).toBeUndefined();
    expect(draw("in_transit", [])).toBeUndefined();
  });
  it("puts every courier's sample inside India's frame", async () => {
    for (const [c, n, f] of [["franchexpress", "22638510764", "delivered.json"], ["shreemaruti", "26000000000001", "delivered.json"], ["bluedart", "77612345678", "delivered.html"], ["delhivery", "1234567890123", "public_delivered.json"], ["indiapost", "SH501530581IN", "delivered.json"], ["dtdc", "7X102384333", "pickup_rescheduled.html"]]) {
      stubFetch([{ body: fixture(c, f) }]);
      const r = mapRoute(await getCarrier(c)!.track(n, { relayUrl: "https://r.example", relaySecret: "s" }));
      for (const p of r?.points ?? []) expect(p.x > 0 && p.x < 600 && p.y > 0 && p.y < 640, `${c} ${p.name}`).toBe(true);
      vi.unstubAllGlobals();
    }
  });
});

it("draws all of India, as Indian law asks", () => {
  // Even-odd test against the outline itself: a different source would split these.
  const rings = INDIA.split("Z").filter(Boolean).map((r) => r.slice(1).split("L").map((p) => p.split(" ").map(Number)));
  const y = (a: number) => (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (a * Math.PI) / 360));
  const inside = (lon: number, lat: number) => {
    const [px, py] = [(lon - 68) * 20, (y(37.2) - y(lat)) * 20];
    return rings.some((r) => r.reduce((c, [x1, y1], i) => { const [x2, y2] = r[(i + 1) % r.length]; return y1 > py !== y2 > py && px < ((x2 - x1) * (py - y1)) / (y2 - y1) + x1 ? !c : c; }, false));
  };
  for (const [name, lon, lat] of [["Gilgit", 74.31, 35.92], ["Muzaffarabad", 73.47, 34.37], ["Aksai Chin", 79.5, 35.1], ["Tawang", 91.87, 27.59]] as const) expect(inside(lon, lat), name).toBe(true);
  for (const [name, lon, lat] of [["Lahore", 74.34, 31.55], ["Lhasa", 91.1, 29.65], ["Kathmandu", 85.32, 27.7]] as const) expect(inside(lon, lat), name).toBe(false);
  expect(landmarks()).toHaveLength(34); // every one is in the list
});
