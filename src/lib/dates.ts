// Carrier scan timestamps arrive as whatever string the carrier renders:
//   Amazon      "Sep 20, 2026, 10:35:21 AM"
//   Delhivery   "2026-09-20T10:35:21" (sometimes with a zone or millis)
//   TPC         "08 Sep 2026 10:48:00"
//   Blue Dart   "<date cell> <time cell>" e.g. "20-Sep-2026 10:35"
//   ST Courier / Shiprocket   "<date> <time>" in DD-MM-YYYY or DD/MM/YYYY
//
// The raw string is kept on TrackingEvent.timestamp untouched — the poller's
// last_event_hash is built from it, so changing it would fire a spurious
// "status changed" email to every watcher. This module only *interprets* it
// for display. Every carrier here is Indian, so a time without an explicit
// zone is taken as IST (+05:30). Anything unrecognised returns null and the
// UI falls back to the raw string.

const IST_OFFSET_MIN = 5 * 60 + 30;
const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};

const MONTH_NAMES = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

// A month by abbreviation or full name; undefined for anything else, so
// "09 Octopus 2026" is not quietly read as October.
function monthIndex(word: string): number | undefined {
  const w = word.toLowerCase();
  if (w in MONTHS) return MONTHS[w];
  const full = MONTH_NAMES.indexOf(w);
  return full >= 0 ? full : undefined;
}

// Null for a date or time that doesn't exist ("31-02-2026", "25:61"). Date.UTC
// would roll those over into a real but different moment (3 March, 2:01 the
// next morning), and the page would show that with full confidence; null lets
// the caller fall back to the carrier's own text, as for any unreadable date.
function fromIst(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date | null {
  if (mo < 0 || mo > 11 || h > 23 || mi > 59 || s > 59) return null;
  // Day 0 of the next month is the last day of this one.
  if (d < 1 || d > new Date(Date.UTC(y, mo + 1, 0)).getUTCDate()) return null;
  return new Date(Date.UTC(y, mo, d, h, mi, s) - IST_OFFSET_MIN * 60_000);
}

function applyMeridiem(h: number, ampm?: string): number {
  if (!ampm) return h;
  const p = ampm.toLowerCase();
  if (p === "pm" && h < 12) return h + 12;
  if (p === "am" && h === 12) return 0;
  return h;
}

const TIME = String.raw`(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?\s*(am|pm)?)?`;
// DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY
const RE_DMY_NUM = new RegExp(String.raw`^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})${TIME}$`, "i");
// DD-MMM-YYYY, DD MMM YYYY, DD MMM, YYYY, DD Month YYYY
const RE_DMY_MON = new RegExp(String.raw`^(\d{1,2})[-\s]([A-Za-z]{3,9})[-\s,]+(\d{4})${TIME}$`, "i");
// MMM DD, YYYY (Amazon)
const RE_MDY_MON = new RegExp(String.raw`^([A-Za-z]{3,9})\s+(\d{1,2}),?\s+(\d{4})${TIME}$`, "i");
// YYYY-MM-DD HH:mm[:ss] (no zone)
const RE_YMD = new RegExp(String.raw`^(\d{4})-(\d{2})-(\d{2})${TIME}$`, "i");
// Full ISO with zone designator: let Date handle it.
const RE_ISO_ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;
// ISO without zone, possibly with millis: strip millis, treat as IST.
const RE_ISO_NAIVE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/;

export function parseCarrierDate(raw: string | undefined | null): Date | null {
  if (!raw) return null;
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return null;

  let m: RegExpMatchArray | null;

  if (RE_ISO_ZONED.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t) : null;
  }
  if ((m = s.match(RE_ISO_NAIVE))) {
    return fromIst(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], m[6] ? +m[6] : 0);
  }
  if ((m = s.match(RE_YMD))) {
    return fromIst(+m[1], +m[2] - 1, +m[3], applyMeridiem(+(m[4] ?? 0), m[7]), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  if ((m = s.match(RE_DMY_NUM))) {
    return fromIst(+m[3], +m[2] - 1, +m[1], applyMeridiem(+(m[4] ?? 0), m[7]), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  if ((m = s.match(RE_DMY_MON))) {
    // "Sep", "Sept" or the full name ("09 October 2026", Blue Dart's expected date).
    const mo = monthIndex(m[2]);
    if (mo === undefined) return null;
    return fromIst(+m[3], mo, +m[1], applyMeridiem(+(m[4] ?? 0), m[7]), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  if ((m = s.match(RE_MDY_MON))) {
    const mo = monthIndex(m[1]);
    if (mo === undefined) return null;
    return fromIst(+m[3], mo, +m[2], applyMeridiem(+(m[4] ?? 0), m[7]), +(m[5] ?? 0), +(m[6] ?? 0));
  }
  return null;
}

const DATE_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  day: "numeric",
  month: "short",
  year: "numeric",
});
const TIME_FMT = new Intl.DateTimeFormat("en-IN", {
  timeZone: "Asia/Kolkata",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

// "20 Sept 2026, 10:35 am IST". Always IST: that is the zone every carrier
// stamps in, and showing a Bhiwandi scan in the viewer's zone would confuse
// more than it helps.
export function formatCarrierDate(d: Date, withTime = true): string {
  const date = DATE_FMT.format(d).replace("Sept", "Sep");
  if (!withTime) return date;
  return `${date}, ${TIME_FMT.format(d).replace(/\s?(am|pm)/, " $1")} IST`;
}

// Coarse relative phrase for "how fresh is this scan". Deliberately rounds
// hard — "3 hours ago" is what people want to know, not "2 h 47 min ago".
const units = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

export function relativeTime(d: Date, now: Date = new Date()): string {
  const diff = now.getTime() - d.getTime();
  const abs = Math.abs(diff);
  const future = diff < 0;
  const min = Math.round(abs / 60_000);
  let phrase: string;
  if (min < 1) phrase = "just now";
  else if (min < 60) phrase = units(min, "minute");
  else if (min < 60 * 24) phrase = units(Math.round(min / 60), "hour");
  else if (min < 60 * 24 * 14) phrase = units(Math.round(min / (60 * 24)), "day");
  else phrase = units(Math.round(min / (60 * 24 * 7)), "week");
  if (phrase === "just now") return phrase;
  return future ? `in ${phrase}` : `${phrase} ago`;
}

// Display pair for a raw carrier string: normalised text when parseable,
// otherwise the raw string as-is.
export function displayCarrierDate(raw: string | undefined | null): { text: string; date: Date | null } {
  const date = parseCarrierDate(raw);
  return { text: date ? formatCarrierDate(date) : (raw ?? "").trim(), date };
}

/**
 * A scan time as users should read it, whatever format the carrier sent:
 * "29 Sep 2026, 9:20 am IST". Unparseable text ("just now") passes through.
 * Every place that shows a timestamp outside the React timeline — emails,
 * WhatsApp — goes through this, so an ISO string (Ekart) or a carrier's own
 * format never reaches a person raw.
 */
export function formatEventTime(raw: string | undefined | null): string {
  return displayCarrierDate(raw).text;
}

/**
 * An expected-delivery date. Carriers mean a day, not an instant — Blue Dart
 * sends "26 Sep 2026" (parses to midnight), Ekart an end-of-day epoch — so show
 * the date only. Text we can't parse ("14 Sep 2026, Afternoon") passes through.
 */
export function formatEta(raw: string | undefined | null): string {
  const d = parseCarrierDate(raw);
  return d ? formatCarrierDate(d, false) : (raw ?? "").trim();
}
