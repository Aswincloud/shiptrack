import type { TrackingResult } from "@/carriers/types";
import { deliveryIndex, placeNow, routeOf, stopsOf } from "../journey";
import { project } from "./india";
import { TOWNS } from "./towns";

// Puts a parcel's stops on the map. Couriers name places loosely, and a dot in
// the wrong state is worse than no dot, so anything doubtful is left out: a
// village not in the list, a name two big towns share, a small town far from
// the rest of the journey.

interface Town {
  name: string;
  state: string;
  lon: number;
  lat: number;
  /** Thousands of people. */
  people: number;
}
const BIG = 200;
/** A smaller town, taken on its name alone, must be this near its neighbours on the route. */
const NEAR_KM = 500;

const key = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

// Older and other spellings couriers still use.
const ALSO: Record<string, string> = {
  pondicherry: "puducherry", pondy: "puducherry", bangalore: "bengaluru", bombay: "mumbai", madras: "chennai", calcutta: "kolkata",
  mysore: "mysuru", mangalore: "mangaluru", hubli: "hubballi", belgaum: "belagavi", bellary: "ballari", gulbarga: "kalaburagi", shimoga: "shivamogga",
  trivandrum: "thiruvananthapuram", cochin: "kochi", ernakulam: "kochi", calicut: "kozhikode", trichy: "tiruchirappalli", tiruchi: "tiruchirappalli",
  tirupur: "tiruppur", viluppuram: "villupuram", gurgaon: "gurugram", allahabad: "prayagraj", baroda: "vadodara", vizag: "visakhapatnam", poona: "pune",
};

let index: Map<string, Town[]> | undefined;
function towns(): Map<string, Town[]> {
  if (index) return index;
  index = new Map();
  for (const row of TOWNS.split(";")) {
    const [name, state, lon, lat, people] = row.split(",");
    const k = key(name);
    const same = index.get(k);
    const town = { name, state, lon: Number(lon), lat: Number(lat), people: Number(people) };
    if (same) same.push(town); // biggest first, as in the list
    else index.set(k, [town]);
  }
  return index;
}
const named = (name: string) => towns().get(ALSO[key(name)] ?? key(name)) ?? [];

// States as couriers write them, folded where they mix two up (Puducherry's
// hubs are "TN" at ST Courier, and Telangana was Andhra Pradesh until 2014).
const STATES: Record<string, string> = {
  tn: "TN", tamilnadu: "TN", py: "TN", puducherry: "TN", pondicherry: "TN", ka: "KA", karnataka: "KA", kl: "KL", kerala: "KL",
  ap: "AP", andhrapradesh: "AP", tg: "AP", ts: "AP", telangana: "AP", mh: "MH", maharashtra: "MH", gj: "GJ", gujarat: "GJ", dl: "DL", delhi: "DL",
  hr: "HR", haryana: "HR", up: "UP", uttarpradesh: "UP", uk: "UK", ua: "UK", uttarakhand: "UK", pb: "PB", punjab: "PB", rj: "RJ", rajasthan: "RJ",
  mp: "MP", madhyapradesh: "MP", wb: "WB", westbengal: "WB", br: "BR", bihar: "BR", jh: "JH", jharkhand: "JH", cg: "CG", ct: "CG", chhattisgarh: "CG",
  od: "OD", or: "OD", odisha: "OD", orissa: "OD", as: "AS", assam: "AS", hp: "HP", himachalpradesh: "HP", jk: "JK", jammuandkashmir: "JK",
  la: "LA", ladakh: "LA", ch: "CH", chandigarh: "CH", ga: "GA", goa: "GA",
};
function stateIn(raw: string | undefined): string | undefined {
  const [, ...rest] = (raw ?? "").split(/→|-to-/i)[0].split(/[,(]/);
  return rest.map((part) => STATES[key(part)]).find(Boolean);
}

/** After these the town is only part of an address: "Salem Road" isn't Salem. */
const STREET = /^(?:road|rd|street|st|nagar|colony|cross|main|highway|bypass|gate|layout|puram|pet)$/i;

/** The town a stop is in. `sure` is false when only its name says so. */
export function locate(place: string, raw?: string): { town: Town; sure: boolean } | undefined {
  const words = place.replace(/\b(?:mini )?hub\b/gi, " ").trim().split(/\s+/);
  let found = named(words.join(" "));
  // "Chennai Airport", "Bengaluru HSR": the city comes first. Only for big ones.
  for (let n = words.length - 1; n > 0 && found.length === 0; n--) {
    if (!STREET.test(words[n])) found = named(words.slice(0, n).join(" ")).filter((t) => t.people >= BIG);
  }
  const state = stateIn(raw);
  if (state) {
    const there = found.find((t) => (STATES[t.state.toLowerCase()] ?? t.state) === state);
    if (there) return { town: there, sure: true };
  }
  const [town, rival] = found;
  if (!town || (rival && rival.people * 5 > town.people)) return undefined;
  // A state that doesn't fit is a sign of another, smaller place of that name.
  if (state && town.people < BIG) return undefined;
  return { town, sure: town.people >= BIG };
}

function km(a: Town, b: Town): number {
  const r = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * r) / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(((b.lon - a.lon) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export interface MapPoint {
  name: string;
  x: number;
  y: number;
  state: "past" | "here" | "next";
}
export interface MapRoute {
  points: MapPoint[];
  /** The parcel's latest stop, when it is one we couldn't place. */
  missing?: string;
}

/** The journey as points on the map, or undefined with fewer than two towns to join. */
export function mapRoute(s: Pick<TrackingResult, "status" | "events" | "origin" | "destination">): MapRoute | undefined {
  const end = s.status === "delivered" ? deliveryIndex(s.events) : -1;
  const events = end >= 0 ? s.events.slice(0, end + 1) : s.events; // not where the paperwork went afterwards
  const stops = stopsOf(events).filter((x): x is typeof x & { place: string } => x.place !== undefined);
  if (stops.length === 0) return undefined;
  const route = routeOf(s);
  const next = route.find((n) => n.state === "next" && n.name !== "Delivery")?.name;

  const last = stops[stops.length - 1];
  // By town, not by words: "Pondicherry hub", then delivered in "Puducherry".
  const place = placeNow(s);
  const lastTown = locate(last.place, last.seen?.location)?.town.name;
  const now = !!place && !!lastTown && (place === last.place || locate(place)?.town.name === lastTown) && !route.some((n) => n.left);
  let found = [
    ...stops.map((x) => ({ at: locate(x.place, x.seen?.location), state: x === last && now ? ("here" as const) : ("past" as const) })),
    ...(next ? [{ at: locate(next), state: "next" as const }] : []),
  ].filter((p): p is { at: NonNullable<typeof p.at>; state: MapPoint["state"] } => p.at !== undefined);
  found = found.filter((p, i) => p.at.sure || [found[i - 1], found[i + 1]].some((o) => o && km(o.at.town, p.at.town) <= NEAR_KM));

  const points: MapPoint[] = [];
  for (const { at, state } of found) {
    const before = points[points.length - 1];
    if (before?.name === at.town.name) {
      if (state === "here") before.state = "here";
      continue; // two hubs in one city
    }
    const [x, y] = project(at.town.lon, at.town.lat);
    points.push({ name: at.town.name, x, y, state });
  }
  if (new Set(points.map((p) => p.name)).size < 2) return undefined;
  return { points, missing: lastTown ? undefined : last.place.replace(/ van delivery$/i, "") };
}

// Chosen by hand: the list's own figures count some districts as towns.
const LANDMARKS = [
  "Delhi", "Mumbai", "Chennai", "Kolkata", "Bengaluru", "Hyderabad", "Ahmedabad", "Jaipur", "Lucknow", "Nagpur", "Bhopal", "Patna", "Guwahati",
  "Srinagar", "Amritsar", "Dehradun", "Bhubaneswar", "Raipur", "Ranchi", "Visakhapatnam", "Vijayawada", "Kochi", "Coimbatore", "Madurai",
  "Tiruchirappalli", "Mangaluru", "Hubballi", "Surat", "Indore", "Varanasi", "Jodhpur", "Thiruvananthapuram", "Pune", "Salem",
];
export interface Label {
  name: string;
  x: number;
  y: number;
}
let every: Label[] | undefined;
/** Every town in the list, biggest first, for a map zoomed in. */
export function allTowns(): Label[] {
  every ??= [...towns().values()].flat().sort((a, b) => b.people - a.people).map((t) => {
    const [x, y] = project(t.lon, t.lat);
    return { name: t.name, x, y };
  });
  return every;
}
/** Big cities to get one's bearings by, best known first. */
export function landmarks(): Label[] {
  return LANDMARKS.flatMap((name) => {
    const t = named(name)[0];
    if (!t) return [];
    const [x, y] = project(t.lon, t.lat);
    return [{ name, x, y }];
  });
}
