// Guess which carriers could own a tracking number from its shape alone.
//
// Indian courier IDs overlap heavily — Blue Dart, Delhivery, Amazon Shipping
// and ST Courier are all plain digit strings of similar length — so this
// returns an ordered list of *candidates*, not a single answer. The caller
// queries them and keeps the first that resolves.
//
// Patterns mirror each carrier's own `invalid_input` check so we never send a
// number a carrier would reject outright. Order within a group is by how
// common the carrier is for that shape; Shiprocket is always last because it
// accepts almost anything and only resolves shipments booked through it.

const CANDIDATES: { id: string; pattern: RegExp }[] = [
  // Four letters + ten digits: Ekart / Flipkart (e.g. "FMPP4307095480").
  { id: "ekart", pattern: /^[A-Z]{4}[0-9]{10}$/i },
  // One letter + 6-7 digits: AKR Express LR numbers (e.g. "A3983104").
  { id: "akr", pattern: /^[A-Z][0-9]{6,7}$/i },
  // Letter prefix + digits: TPC consignment numbers (e.g. "CHE123456789").
  { id: "tpc", pattern: /^[A-Z]{2,5}[0-9]{4,15}$/i },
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
  return CANDIDATES.filter((c) => c.pattern.test(id)).map((c) => c.id);
}
