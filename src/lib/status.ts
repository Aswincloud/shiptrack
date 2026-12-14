import { isAwaitingPickup } from "@/carriers/normalize";

// What a person sees as a shipment's status: the result card, share page,
// dashboard, admin view, emails and WhatsApp all go through displayStatus(),
// so a shipment reads the same everywhere.
//
// The coarse ShipmentStatus enum still drives colour and alerts (the poller,
// WhatsApp milestones, terminal states). It is too coarse to *show*: "pending"
// covered both "Shipping label created" and "Pickup employee is out", and the
// pill read "Pending" next to a scan that said something specific. So the
// label is derived from the latest scan's own words:
//
//   1. a rule for that status recognises the wording -> a short label
//      ("Arrived at hub", "Delivery rescheduled", "Label created");
//   2. no rule matches -> the carrier's words, tidied and shortened, so the
//      pill can never contradict the scan (this also covers a carried-forward
//      status under an unrecognised remark);
//   3. no scan text at all -> a stage label for the status.
//
// "Delivered" always reads "Delivered"; the detail stays in the scan text.
// "Awaiting pickup" appears only when the scan says the parcel is waiting for
// or ready for pickup, never as a generic stand-in for "pending".

type Rule = { label: string; test: (t: string, squashed: string) => boolean };
const has = (...words: string[]) => (t: string) => words.some((w) => t.includes(w));

const RULES: Record<string, Rule[]> = {
  pending: [
    {
      label: "Pickup failed",
      test: (_t, s) => ["pickupfailed", "pickupnotdone", "pickupattempt", "pickupexception", "pickupcancel", "notpicked"].some((w) => s.includes(w)),
    },
    {
      label: "Awaiting pickup",
      test: (t, s) => isAwaitingPickup(t) || s.includes("readytobedispatched") || s.includes("readyfordispatch"),
    },
    { label: "Order confirmed", test: has("confirm") },
    { label: "Label created", test: has("label", "creat", "manifest") },
    { label: "Booked", test: has("book") },
  ],
  picked_up: [
    { label: "Booked", test: has("booked") },
    { label: "Picked up", test: (t, s) => has("picked", "pick up", "pickup")(t) || s.includes("pickupdone") },
  ],
  in_transit: [
    { label: "Delayed", test: has("delay") },
    {
      label: "Arrived at hub",
      test: has("received", "recieved", "arrived", "reached", "present at", "inscan", "in-scan", "in scan", "being processed at"),
    },
    {
      label: "Departed hub",
      test: has("despatch", "dispatch", "departed", "outscan", "out scan", "forwarded", "connected", "loaded"),
    },
    { label: "In transit", test: has("transit", "shipped", "bag") },
  ],
  out_for_delivery: [
    {
      label: "Out for delivery",
      test: (t, s) => has("out for del", "out-for-delivery", "for delivery")(t) || s.includes("outfordelivery"),
    },
  ],
  exception: [
    { label: "Delivery rescheduled", test: has("reschedul") },
    { label: "Recipient unavailable", test: has("not available", "not reachable", "door lock", "premises closed", "closed", "unavailable") },
    { label: "Refused by recipient", test: has("refused", "reject") },
    { label: "Address issue", test: has("address", "incomplete", "incorrect", "out of delivery area") },
    { label: "Held", test: has("hold", "held", "unclaimed", "cod not ready") },
    { label: "Misrouted", test: has("misrout") },
    { label: "Damaged or lost", test: has("damage", "lost") },
    { label: "Cancelled", test: has("cancel") },
    {
      label: "Delivery attempted",
      test: (t) => has("attempt", "undeliver", "not delivered", "unable to deliver", "missed")(t) || /^ud\b/.test(t),
    },
  ],
  returned: [
    { label: "Return initiated", test: (t, s) => s.includes("returninitiated") || s.includes("rtoinitiated") },
    {
      label: "Returned to sender",
      test: (t, s) => has("returned", "rto delivered", "return to origin")(t) || s.includes("rtodelivered"),
    },
    { label: "Returning to sender", test: has("return", "rto") },
  ],
};

// Stage label when there is no scan text to go on.
const STAGE_LABELS: Record<string, string> = {
  pending: "Not picked up yet",
  picked_up: "Picked up",
  in_transit: "In transit",
  out_for_delivery: "Out for delivery",
  delivered: "Delivered",
  exception: "Delivery issue",
  returned: "Returned to sender",
  unknown: "Update received",
};

const MAX_LABEL = 40;

// The carrier's own words as a label: whitespace collapsed, snake_case and
// ALL CAPS sentence-cased, cut at a word boundary.
export function tidyDescription(raw: string): string {
  let s = raw.replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/[.:;,\s-]+$/, "");
  if (!s) return "";
  if (!/[a-z]/.test(s)) s = s.toLowerCase();
  s = s[0].toUpperCase() + s.slice(1);
  if (s.length > MAX_LABEL) {
    const cut = s.slice(0, MAX_LABEL);
    const space = cut.lastIndexOf(" ");
    s = `${(space > 20 ? cut.slice(0, space) : cut).replace(/[\s,.:;-]+$/, "")}…`;
  }
  return s;
}

/**
 * The label to show for a shipment status, from the latest scan's wording.
 * `status` may also be a non-shipment state ("cancelled", "awaiting
 * confirmation"), which reads as itself.
 */
export function displayStatus(status: string, description?: string | null): string {
  const key = status.trim().toLowerCase();
  if (key === "delivered") return "Delivered";

  const desc = (description ?? "").trim();
  if (desc) {
    const t = desc.toLowerCase();
    const squashed = t.replace(/[^a-z]/g, "");
    const hit = (RULES[key] ?? []).find((r) => r.test(t, squashed));
    if (hit) return hit.label;
    // Unrecognised wording under a shipment status: show what the carrier said.
    if (key in STAGE_LABELS) return tidyDescription(desc) || STAGE_LABELS[key];
  }

  if (key in STAGE_LABELS) return STAGE_LABELS[key];
  const plain = key.replace(/_/g, " ");
  return plain ? plain[0].toUpperCase() + plain.slice(1) : "";
}

/** Status label without scan text, e.g. for "was …" in an alert email. */
export function humanStatus(status: string): string {
  return displayStatus(status);
}
