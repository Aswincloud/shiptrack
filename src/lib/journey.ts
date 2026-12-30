import type { ShipmentStatus, TrackingEvent } from "@/carriers/types";
import { isFailedAttempt } from "@/carriers/normalize";
import { parseCarrierDate } from "./dates";
import { displayStatus } from "./status";

// Turns a courier's flat list of scans into what a person asked: where is it,
// how did it get there, what is left. Used by the result page, the shared
// tracking page and the dashboard's history window.
//
// Couriers write places in every shape ("KARNAL, HARYANA, 132001", "MUMBAI
// CHAKALA HUB", "Viluppuram_Pallithennal_P (Tamil Nadu)"), leave them out, or
// give the place a parcel was *sent to* as if it were there. The rule here is
// to say less when unsure: a headline must never put a parcel somewhere the
// scans don't.

export interface Stop {
  /** Cleaned-up place name. Undefined when no scan so far gave one. */
  place?: string;
  /** Oldest first, like the input. */
  scans: TrackingEvent[];
  /** The first scan that itself named this place, so when it was known to be here. */
  seen?: TrackingEvent;
}

type Shipment = { status: ShipmentStatus; events: TrackingEvent[]; origin?: string; destination?: string };

// A state code and a three-letter city code, as South Indian couriers write a
// place ("TNPDY" is Pondicherry), alone or with a branch ("TNNMK-RS2"). KA and
// AP can start a real town ("KARUR"), so those need three consonants after them.
const CITY_CODE = /^(?:(?:TN|KL|TS|TG|MH|GJ|DL)[A-Z]{3}|(?:KA|AP)[B-DF-HJ-NP-TV-Z]{3})(?:-[A-Z0-9]{2,4})?$/;

const ARROW = /\s*(?:→|-to-)\s*/i;

/** A courier's place text as a person would write it. Undefined for blanks and internal codes. */
export function tidyPlace(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  let s = raw.split(ARROW)[0];
  s = s
    .replace(/\([^)]*\)/g, " ") // "(Tamil Nadu)"
    .split(",")[0] // state and PIN after the first comma
    .trim();
  // Branch codes such as ST Courier's "TNPDY-TUV" mean nothing to a reader.
  if (/^[A-Z]{2,6}-[A-Z]{2,4}$/.test(s) || CITY_CODE.test(s)) return undefined;
  s = s.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  // A lone trailing letter is a code or a cut-off word: "Hyderabad Dartplus H".
  s = s.replace(/(\S{3,}) [A-Za-z]$/, "$1");
  if (!/[a-z]{2}/i.test(s)) return undefined;
  const single = !s.includes(" ");
  return s
    .split(" ")
    .map((w) => {
      if (/^hub$/i.test(w)) return "hub";
      if (/[a-z]/.test(w)) return w;
      // All capitals: keep initials ("HSR", "MEPZ", India Post's "SO" for sub
      // office), sentence-case the rest.
      if (w.length <= 2 || !/[AEIOU]/.test(w) || (single && w.length <= 4)) return w;
      return w[0] + w.slice(1).toLowerCase();
    })
    .join(" ");
}

// Same town, different spelling, for deciding whether two names are one stop.
const SAME: [RegExp, string][] = [
  [/\b(?:pondicherry|pondy|pondichery)\b/g, "puducherry"],
  [/\bbangalore\b/g, "bengaluru"],
  [/\bbombay\b/g, "mumbai"],
  [/\bmadras\b/g, "chennai"],
];
function placeKey(place: string): string {
  let k = place.toLowerCase().replace(/\b(?:mini )?hub\b/g, "").replace(/\s+/g, " ").trim();
  for (const [re, to] of SAME) k = k.replace(re, to);
  return k;
}
function samePlace(a: string, b: string): boolean {
  const x = placeKey(a);
  const y = placeKey(b);
  return x !== "" && y !== "" && (x === y || x.includes(y) || y.includes(x));
}

/**
 * Where a scan says the parcel is heading, when it says so. TPC puts the
 * place it was sent to in its location field ("Despatched to Ahmedabad" at
 * "Ahmedabad"), so that must not be read as having got there.
 */
function headingTo(ev: TrackingEvent): string | undefined {
  // ST Courier names the round, not just the place: "KOTTAKUPPAM -VAN DELIVERY".
  if ((ev.location ?? "").split(ARROW)[1]) return sentTo(ev)?.replace(/ van delivery$/i, "");
  const m = ev.description.match(/^\s*d[ei]spatched to (.+)$/i);
  return m ? tidyPlace(m[1]) : undefined;
}

/** The "to" half of a location that gives both ("Pondicherry hub, TN -to- KOTTAKUPPAM, TN"). */
export function sentTo(ev: TrackingEvent): string | undefined {
  return tidyPlace((ev.location ?? "").split(ARROW)[1]);
}

function scanPlace(ev: TrackingEvent): string | undefined {
  const at = tidyPlace(ev.location);
  if (at && /^\s*d[ei]spatched to /i.test(ev.description)) {
    const to = headingTo(ev);
    if (to && samePlace(at, to)) return undefined; // the destination, not the scan's own place
  }
  return at;
}

/** Scans grouped into stops, oldest first. A scan without a place belongs to the stop before it. */
export function stopsOf(events: TrackingEvent[]): Stop[] {
  const stops: Stop[] = [];
  for (const ev of events) {
    const place = scanPlace(ev);
    const last = stops[stops.length - 1];
    if (!last) stops.push({ place, scans: [ev], seen: place ? ev : undefined });
    else if (!place) last.scans.push(ev);
    else if (!last.place) {
      // Everything so far had no place (a label, a pickup): it began here.
      last.place = place;
      last.seen = ev;
      last.scans.push(ev);
    } else if (placeKey(last.place) === placeKey(place)) last.scans.push(ev);
    else stops.push({ place, scans: [ev], seen: ev });
  }
  return stops;
}

const isHub = (place: string) => /\bhub$/.test(place);
const withoutHub = (place: string) => place.replace(/\s+(?:Mini )?hub$/i, "");
const inPlace = (place: string) => (isHub(place) ? `at the ${place}` : `in ${place}`);

/**
 * The scan that delivered it, not paperwork added later ("POD uploaded"), which
 * keeps the delivered status. -1 if only the courier's summary says delivered.
 */
export function deliveryIndex(events: TrackingEvent[]): number {
  let i = events.findLastIndex((e) => e.status === "delivered");
  while (i > 0 && events[i - 1].status === "delivered") i--;
  return i;
}

/**
 * The place the parcel is known to be now: the latest scan's own (for a
 * delivered parcel, the delivery scan's). A delivery without one ("Delivered to
 * consignee") was in the town the parcel was last out for delivery in. Never
 * just the previous stop: an "Arrived" with no place, after leaving Chennai, is
 * an arrival somewhere else.
 */
export function placeNow(s: Shipment): string | undefined {
  const i = s.status === "delivered" ? deliveryIndex(s.events) : s.events.length - 1;
  const scan = s.events[i];
  if (!scan) return undefined;
  const own = scanPlace(scan);
  if (own || s.status !== "delivered") return own;
  const before = s.events.slice(0, i).findLast((e) => scanPlace(e) !== undefined);
  return before?.status === "out_for_delivery" ? scanPlace(before) : undefined;
}

/**
 * How many times it went out and came back undelivered. A courier can write
 * several scans about one failure, so each one needs its own out-for-delivery
 * scan first. That also leaves out a rescheduled pickup or an early misroute.
 */
function failedDeliveries(events: TrackingEvent[]): number {
  let failed = 0;
  let out = false;
  for (const ev of events) {
    if (ev.status === "out_for_delivery") out = true;
    else if (out && ev.status === "exception" && isFailedAttempt(ev.description)) {
      failed++;
      out = false;
    }
  }
  return failed;
}
// Labels that only say this try didn't work. "Refused" or "Address issue" say
// why, which is worth more than a count.
const TRY_AGAIN = new Set(["Delivery rescheduled", "Delivery attempted", "Recipient unavailable"]);

/** What a scan means, for courier wording that leaves a reader guessing. */
export function meaning(ev: TrackingEvent | undefined): string | undefined {
  // ST Courier's "UD - for Consignee Rescheduled Delivery". The scans can't show
  // who asked, so it is reported as the courier's word.
  if (ev && /^\s*ud\b.*\bconsignee rescheduled\b/i.test(ev.description)) {
    return "It wasn’t delivered. The courier says the receiver asked for another day.";
  }
  return undefined;
}

/** The one-line answer to "where's my parcel?". */
export function headline(s: Shipment): string {
  const latest = s.events[s.events.length - 1];
  const label = displayStatus(s.status, latest?.description);
  const place = placeNow(s);
  // The last place any scan named, only ever used as "last seen".
  const known = stopsOf(s.events).at(-1)?.place;
  const lastSeen = known ? `On the way, last seen ${inPlace(known)}` : "On the way";

  switch (s.status) {
    case "delivered":
      return place ? `Delivered in ${withoutHub(place)}` : "Delivered";
    case "out_for_delivery":
      return label === "Out for delivery" && place ? `Out for delivery in ${withoutHub(place)}` : label;
    case "picked_up":
      // Other labels are the courier's own words, often with the place in them.
      return place && (label === "Booked" || label === "Picked up") ? `${label} ${inPlace(place)}` : label;
    case "in_transit": {
      const to = latest ? headingTo(latest) : undefined;
      if (to) return `On the way to ${isHub(to) ? `the ${to}` : to}`;
      if (label === "Departed hub") return place ? `On the way from ${withoutHub(place)}` : lastSeen;
      if (label === "Arrived at hub") return place ? `It’s ${inPlace(place)}` : lastSeen;
      if (label === "In transit") return lastSeen;
      if (label === "Delayed") return "On the way, but running late";
      return label;
    }
    case "exception": {
      const failed = latest && isFailedAttempt(latest.description) && TRY_AGAIN.has(label) ? failedDeliveries(s.events) : 0;
      return failed > 1 ? `Delivery failed ${failed} times` : label;
    }
    default:
      // Waiting, problems, returns and anything unrecognised: the status label
      // already comes from the courier's own words.
      return label;
  }
}

/** Which of the page's colours a status gets. */
export type Tone = "moving" | "done" | "stuck" | "waiting";
export function toneOf(status: string): Tone {
  switch (status) {
    case "delivered":
      return "done";
    case "exception":
    case "returned":
      return "stuck";
    case "picked_up":
    case "in_transit":
    case "out_for_delivery":
      return "moving";
    default:
      return "waiting";
  }
}

export interface RouteNode {
  name: string;
  /** When it got there: the first scan at that stop. */
  at?: Date;
  state: "past" | "here" | "next";
  /** It has left this stop and is on the road to the next one. */
  left?: boolean;
  /** Stops folded into this one to keep the line readable. */
  folded?: number;
}

const MAX_STOPS = 3;

/**
 * The stops for the route line: where it has been, where it is, what is left.
 * Empty when no scan named a place, since a line with nothing on it is noise.
 */
export function routeOf(s: Shipment): RouteNode[] {
  const stops = stopsOf(s.events).filter((x): x is Stop & { place: string } => x.place !== undefined);
  if (stops.length === 0) return [];
  const at = (x: Stop) => parseCarrierDate(x.seen?.timestamp) ?? undefined;
  const all: RouteNode[] = stops.map((x) => ({ name: withoutHub(x.place), at: at(x), state: "past" }));

  // Start, a folded middle, and where it is now.
  const middle = all.length - 2;
  let nodes: RouteNode[] =
    all.length <= MAX_STOPS ? all : [all[0], { name: `${middle} stops`, state: "past", folded: middle }, all[all.length - 1]];

  const last = nodes[nodes.length - 1];
  if (s.status === "delivered") {
    const done = parseCarrierDate(s.events[deliveryIndex(s.events)]?.timestamp) ?? undefined;
    return [...nodes, { name: "Delivered", at: done, state: "here" }];
  }
  last.state = "here";
  const latest = s.events[s.events.length - 1];
  // The latest scan doesn't say where: don't draw the parcel back at the last stop.
  const somewhere = !scanPlace(latest) && (s.status === "in_transit" || s.status === "out_for_delivery" || s.status === "exception");
  const departed = s.status === "in_transit" && (headingTo(latest) || displayStatus(s.status, latest.description) === "Departed hub");
  if (somewhere || departed) last.left = true;
  // A return isn't heading for the recipient any more.
  if (s.status === "returned") return nodes;

  // A destination given only as a code still leaves the next stop, when the
  // latest scan names it.
  const dest = tidyPlace(s.destination) ?? (s.status === "in_transit" ? headingTo(latest) : undefined);
  const local = s.status === "out_for_delivery" || s.status === "exception";
  if (dest && !local && !samePlace(dest, last.name)) nodes = [...nodes, { name: withoutHub(dest), state: "next" }];
  return [...nodes, { name: "Delivery", state: "next" }];
}

// Built once: a long history formats a hundred times or more per render.
const ist = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...o });
const YEAR = ist({ year: "numeric" });
const DAY = ist({ day: "numeric" });
const MONTH = ist({ month: "short" });
const CLOCK = ist({ hour: "numeric", minute: "2-digit", hour12: true });

/** "14 Dec, 5:45 pm" in Indian time, with the year only when it isn't this one. */
export function shortTime(d: Date, now: Date = new Date()): string {
  const year = YEAR.format(d);
  const day = `${DAY.format(d)} ${MONTH.format(d).replace("Sept", "Sep")}${year === YEAR.format(now) ? "" : ` ${year}`}`;
  return `${day}, ${CLOCK.format(d).replace(/\s?(am|pm)/i, (_, x: string) => ` ${x.toLowerCase()}`)}`;
}
