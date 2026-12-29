import { COSTLY_CARRIERS, FORMAT_CARRIERS, validTrackingNumber } from "./validate";

// Guess which carriers could own a tracking number from its shape alone.
//
// Indian courier IDs overlap heavily — Blue Dart, Delhivery, Amazon Shipping
// and ST Courier are all plain digit strings of similar length — so this
// returns an ordered list of *candidates*, not a single answer. The caller
// queries them and keeps the first that resolves.
//
// The patterns below are each carrier's *typical* shape and set the order.
// After them come every other carrier whose own format check (validate.ts)
// accepts the number, so auto-detect asks every carrier that could own it,
// not only the likely ones. Shiprocket is always last because it accepts
// almost anything and only resolves shipments booked through it.

const CANDIDATES: { id: string; pattern: RegExp }[] = [
  // S10 postal articles ending IN: India Post (e.g. "SH501530581IN").
  // (Not WT…IN, which India Post itself rejects; see validate.ts.)
  { id: "indiapost", pattern: /^(?!WT)[A-Z]{2}[0-9]{9}IN$/i },
  // Four letters + ten digits: Ekart / Flipkart (e.g. "FMPP4307095480").
  { id: "ekart", pattern: /^[A-Z]{4}[0-9]{10}$/i },
  // One letter + 6-7 digits: AKR Express LR numbers (e.g. "A3983104").
  { id: "akr", pattern: /^[A-Z][0-9]{6,7}$/i },
  // Letter prefix + digits: TPC consignment numbers (e.g. "CHE123456789").
  { id: "tpc", pattern: /^[A-Z]{2,5}[0-9]{4,15}$/i },
  // DTDC AWBs: digit-letter-digits ("7X102384333") or a single letter then
  // digits ("C5000946201"). Kept letter-bearing on purpose - a DTDC lookup
  // costs the relay a captcha solve, so digit-only numbers never land here.
  { id: "dtdc", pattern: /^(?:[0-9][A-Z][0-9]{6,10}|[A-Z][0-9]{7,11})$/i },
  // Digit-only shapes, most-specific length ranges first.
  { id: "amazon", pattern: /^[0-9]{10,18}$/ },
  // Delhivery reads the same public feed as delhivery.com's own tracking page,
  // so any AWB resolves (the account API only adds detail for our own parcels).
  { id: "delhivery", pattern: /^[0-9]{11,14}$/ },
  { id: "bluedart", pattern: /^[0-9]{6,20}$/ },
  // Shree Maruti AWBs are 14 digits (e.g. "26002100116336").
  { id: "shreemaruti", pattern: /^[0-9]{14}$/ },
  { id: "stcourier", pattern: /^[0-9]{6,11}$/ },
  // Franch Express AWBs seen so far are 11 digits (e.g. "22638510764").
  { id: "franchexpress", pattern: /^[0-9]{10,12}$/ },
  // Anything alphanumeric can be a Shiprocket AWB.
  { id: "shiprocket", pattern: /^[A-Za-z0-9-]{6,30}$/ },
];

export const AUTO_CARRIER = "auto";

export function detectCarriers(trackingNumber: string): string[] {
  const id = trackingNumber.trim();
  if (!id) return [];
  const likely = CANDIDATES.filter((c) => c.pattern.test(id)).map((c) => c.id);
  const possible = FORMAT_CARRIERS.filter((c) => !likely.includes(c) && validTrackingNumber(c, id));
  const all = [...likely, ...possible];
  // Shiprocket last, wherever it came from.
  return [...all.filter((c) => c !== "shiprocket"), ...all.filter((c) => c === "shiprocket")];
}

/** The couriers a number is typical of, for a hint while it is being typed. */
export function likelyCarriers(trackingNumber: string): string[] {
  const id = trackingNumber.trim();
  return CANDIDATES.filter((c) => c.id !== "shiprocket" && c.pattern.test(id)).map((c) => c.id);
}

/**
 * detectCarriers() split into rounds: ask everyone in the first round at once,
 * and go on to the next only if nobody had the shipment.
 *
 * A costly carrier (each lookup is a captcha solve on the operator's own
 * connection) goes first only when the number is typical of it and of no
 * ordinary carrier. DTDC's format is loose, so "PON8334106" and "A3983104"
 * pass it too, and every auto-detected TPC or AKR lookup used to cost a DTDC
 * solve even though TPC or AKR answered. Shiprocket accepts nearly anything, so
 * it doesn't count as a better guess.
 */
export function detectRounds(trackingNumber: string): string[][] {
  const id = trackingNumber.trim();
  const all = detectCarriers(id);
  const typical = CANDIDATES.filter((c) => c.pattern.test(id)).map((c) => c.id);
  const betterGuess = typical.some((c) => !COSTLY_CARRIERS.has(c) && c !== "shiprocket");
  const wait = (c: string) => COSTLY_CARRIERS.has(c) && (betterGuess || !typical.includes(c));
  return [all.filter((c) => !wait(c)), all.filter(wait)].filter((round) => round.length > 0);
}
