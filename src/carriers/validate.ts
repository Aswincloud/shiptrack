// The tracking-number format each carrier accepts, after that carrier's own
// normalisation (trim; upper-case for AKR, Ekart and TPC). This is the single source
// of truth: each carrier's track() rejects anything that fails it, and creating
// a watch checks it too, so a watch can only ever be made for a number its
// carrier could actually track — never free text an attacker wants to see
// repeated in an email we send.
const FORMATS: Record<string, { pattern: RegExp; upper?: boolean }> = {
  akr: { pattern: /^[A-Z][0-9]{6,7}$/, upper: true },
  amazon: { pattern: /^[0-9]{10,18}$/ },
  bluedart: { pattern: /^[0-9]{6,20}$/ },
  delhivery: { pattern: /^[0-9]{8,20}$/ },
  // DTDC AWBs mix letters and digits ("7X102384333", "C5000946201"). A letter
  // is required so digit-only numbers are never auto-detected as DTDC - every
  // DTDC lookup costs the relay a captcha solve.
  dtdc: { pattern: /^(?=.*[A-Z])(?=.*[0-9])[A-Z0-9]{8,12}$/, upper: true },
  ekart: { pattern: /^[A-Z]{2,6}[0-9]{6,14}$/, upper: true },
  franchexpress: { pattern: /^[A-Za-z0-9]{6,20}$/ },
  // India Post S10 articles ("SH501530581IN"). IN suffix only, on purpose:
  // every lookup costs the relay a captcha solve, so foreign postal IDs are
  // never auto-tried against India Post. WT…IN is rejected by India Post
  // itself, so it is excluded here too.
  indiapost: { pattern: /^(?!WT)[A-Z]{2}[0-9]{9}IN$/, upper: true },
  // 14 digits in every AWB seen so far; a little slack either side.
  shreemaruti: { pattern: /^[0-9]{12,16}$/ },
  shiprocket: { pattern: /^[A-Za-z0-9-]{6,30}$/ },
  stcourier: { pattern: /^[0-9]{6,11}$/ },
  tpc: { pattern: /^[A-Z0-9]{6,20}$/, upper: true },
};

/**
 * Carriers where every single lookup makes the operator's home relay solve a
 * captcha. Public lookups of these are capped per visitor (lib/track-limit.ts),
 * and auto-detect doesn't ask them on a hunch (detect.ts).
 */
export const COSTLY_CARRIERS: ReadonlySet<string> = new Set(["dtdc", "indiapost"]);

/** Every carrier with a known format, for auto-detect. */
export const FORMAT_CARRIERS: readonly string[] = Object.keys(FORMATS);

// Own keys only, so an inherited name like "constructor" is an unknown carrier.
function formatFor(carrier: string): { pattern: RegExp; upper?: boolean } | undefined {
  const key = carrier.toLowerCase();
  return Object.prototype.hasOwnProperty.call(FORMATS, key) ? FORMATS[key] : undefined;
}

/** The carrier's normalised form of a tracking number. */
export function normaliseTrackingNumber(carrier: string, trackingNumber: string): string {
  const t = trackingNumber.trim();
  return formatFor(carrier)?.upper ? t.toUpperCase() : t;
}

/** True when the number matches the carrier's format. Unknown carriers fail. */
export function validTrackingNumber(carrier: string, trackingNumber: string): boolean {
  const f = formatFor(carrier);
  return !!f && f.pattern.test(normaliseTrackingNumber(carrier, trackingNumber));
}
