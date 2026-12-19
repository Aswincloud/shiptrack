// Display names for every carrier, keyed by id, in the order the pickers show
// them. This is the one list the UI, the emails and the dashboard read.
//
// It is deliberately free of imports: the home page is a client component and
// must not pull the carrier parsers (registry.ts) into the browser bundle just
// to print "Blue Dart". tests/registry.test.ts checks this list against the
// registry in both directions, so a carrier added there without a line here
// fails CI instead of silently going missing from the home page picker.
export const CARRIER_NAMES: Readonly<Record<string, string>> = {
  bluedart: "Blue Dart",
  shiprocket: "Shiprocket",
  delhivery: "Delhivery",
  dtdc: "DTDC",
  stcourier: "ST Courier",
  tpc: "The Professional Couriers",
  amazon: "Amazon Shipping",
  ekart: "Ekart (Flipkart)",
  franchexpress: "Franch Express",
  akr: "AKR Express",
  shreemaruti: "Shree Maruti Courier",
  indiapost: "India Post",
};

/** Carrier ids in display order. */
export const CARRIER_IDS: readonly string[] = Object.keys(CARRIER_NAMES);

// Own keys only: ids arrive from URLs and stored rows, and "constructor" must
// not resolve to an inherited Object property.
export function isCarrierId(id: string): boolean {
  return Object.prototype.hasOwnProperty.call(CARRIER_NAMES, id.toLowerCase());
}

/** The carrier's display name, or the id itself when we don't know it. */
export function carrierName(id: string): string {
  return isCarrierId(id) ? CARRIER_NAMES[id.toLowerCase()] : id;
}
