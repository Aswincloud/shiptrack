// What someone searching for "<courier> tracking" wants to know, one entry per
// page under /couriers. Everything here is either the courier's own scan
// wording (as seen in real replies; see tests/status.test.ts and the fixtures)
// or how our tracker for it behaves (src/carriers/<id>.ts), so keep it to that:
// no delivery times, phone numbers or claims about the courier we can't check.
//
// DTDC and India Post have no page on purpose. Each of their lookups makes the
// operator's home relay solve a captcha, so they are supported but not promoted.

export interface CourierGuide {
  id: string;
  slug: string;
  /** Name in running text; the registry's own can be longer or carry "The". */
  name: string;
  intro: string;
  number: {
    what: string; // what the courier calls it
    looksLike: string;
    example: string; // shape only, never a real parcel
  };
  /** The courier's wording, then what it means. */
  statuses: [string, string][];
  goodToKnow: string[];
}

export const COURIER_GUIDES: readonly CourierGuide[] = [
  {
    id: "stcourier",
    slug: "st-courier-tracking",
    name: "ST Courier",
    intro: "Enter your ST Courier AWB number to see every scan so far, newest first, with the time and place of each.",
    number: { what: "AWB number", looksLike: "digits only, up to 11 of them", example: "12345678901" },
    statuses: [
      ["Processed & Forwarded", "It has left one ST Courier hub for the next one."],
      ["Out for Delivery", "It is with the delivery person today."],
      ["UD - for Consignee Rescheduled Delivery", "“UD” means undelivered. A delivery was tried or planned and has been moved to another day."],
      ["Delivered", "It has been handed over."],
    ],
    goodToKnow: [
      "ST Courier doesn't publish an expected delivery date, so none is shown.",
      "Its status summary can lag behind its own scans. ShipTrack goes by the newest scan.",
      "A parcel booked today may not show up until its first scan.",
    ],
  },
  {
    id: "tpc",
    slug: "professional-couriers-tracking",
    name: "Professional Couriers",
    intro: "Enter your consignment number from The Professional Couriers (TPC) to see where it has been received, sent on and delivered.",
    number: { what: "consignment number", looksLike: "two to five letters for the booking branch, then digits", example: "CHE123456789" },
    statuses: [
      ["Received at Chennai", "It has reached that branch or hub."],
      ["Despatched to Pune", "It has left for that place and is on the road."],
      ["Out for Delivery", "It is with the delivery person today."],
      ["Delivered", "It has been handed over. The area name shows which branch did it."],
    ],
    goodToKnow: [
      "Type the letters too. The number doesn't work without the branch letters in front.",
      "Old consignments drop out of TPC's system some time after delivery, so an old number can stop working.",
      "TPC doesn't publish an expected delivery date, so none is shown.",
    ],
  },
  {
    id: "delhivery",
    slug: "delhivery-tracking",
    name: "Delhivery",
    intro: "Enter your Delhivery AWB (waybill) number to see its latest status, where it is and how it got there.",
    number: { what: "AWB or waybill number", looksLike: "digits only, usually 11 to 14 of them", example: "12345678901234" },
    statuses: [
      ["Manifested", "The seller has created the shipment. Delhivery hasn't collected it yet."],
      ["Pickup scheduled", "Collection from the seller is booked but hasn't happened."],
      ["Bag Received at Facility", "It has reached a Delhivery hub along with other parcels."],
      ["Call placed to consignee", "Delhivery tried to phone the person receiving it."],
      ["Delivered to consignee", "It has been handed over."],
    ],
    goodToKnow: [
      "“Manifested” is often mistaken for picked up. If it stays there for days, ask the seller, since they arrange the pickup.",
      "Delhivery shows fewer details to the public once a parcel is delivered, so older scans can disappear.",
    ],
  },
  {
    id: "bluedart",
    slug: "blue-dart-tracking",
    name: "Blue Dart",
    intro: "Enter your Blue Dart waybill number to see each scan with its time and place, and the expected delivery date when Blue Dart gives one.",
    number: { what: "waybill or AWB number", looksLike: "digits only, usually 11 of them", example: "12345678901" },
    statuses: [
      ["Pickup Employee Is Out To P/U Shipment", "Someone is on the way to collect it from the sender. It hasn't been picked up yet."],
      ["Shipment Arrived At Hub", "It has reached a Blue Dart hub."],
      ["Shipment Further Connected", "It has left that hub for the next one."],
      ["Network Delay, Will Impact Delivery", "It is still moving, but running late."],
      ["Shipment Out For Delivery", "It is with the delivery person today."],
      ["Shipment Delivered", "It has been handed over."],
    ],
    goodToKnow: ["The expected date can change while the parcel is moving. With alerts on, each email shows the latest one."],
  },
  {
    id: "amazon",
    slug: "amazon-shipping-tracking",
    name: "Amazon Shipping",
    intro: "Amazon Shipping also delivers for shops other than Amazon. If a seller gave you an Amazon Shipping tracking ID, enter it here.",
    number: { what: "tracking ID", looksLike: "digits only, usually 12 of them", example: "123456789012" },
    statuses: [
      ["Shipping label created", "The seller has created the shipment. Amazon hasn't collected it yet."],
      ["Picked up", "Amazon has collected it from the seller."],
      ["Arrived at facility", "It has reached an Amazon site on the way."],
      ["Departed facility", "It has left for the next one."],
      ["Out for delivery", "It is with the delivery person today."],
    ],
    goodToKnow: [
      "This is for parcels from other shops. For something bought on Amazon.in, use Your Orders there: an Amazon order number doesn't work here.",
      "Scan times are shown in Indian time.",
    ],
  },
  {
    id: "ekart",
    slug: "ekart-tracking",
    name: "Ekart",
    intro: "Ekart is Flipkart's courier and also delivers for other shops. Enter the Ekart tracking ID to see its scans.",
    number: { what: "tracking ID", looksLike: "four letters, then ten digits", example: "ABCD1234567890" },
    statuses: [
      ["Shipment Created", "The seller has created the shipment. Ekart hasn't collected it yet."],
      ["Pickup From Seller", "Ekart has collected it."],
      ["Received at (hub name)", "It has reached that Ekart hub."],
      ["Dispatched to MotherHub", "It is on the way to one of Ekart's main sorting centres."],
      ["Delivered", "It has been handed over."],
    ],
    goodToKnow: ["Use the Ekart tracking ID from the shipping message, not the Flipkart order ID that starts with “OD”."],
  },
  {
    id: "franchexpress",
    slug: "franch-express-tracking",
    name: "Franch Express",
    intro: "Enter your Franch Express AWB number to see where it was booked, which hubs it has passed and whether it has been delivered.",
    number: { what: "AWB number", looksLike: "11 digits", example: "12345678901" },
    statuses: [
      ["Consignment Booked", "The sender has handed it over at a Franch Express counter."],
      ["Processed & Forwarded to Hub", "It has left for the hub named on that scan."],
      ["Received at Hub", "It has arrived at that hub."],
      ["Delivered", "It has been handed over."],
    ],
    goodToKnow: ["Franch Express doesn't publish an expected delivery date, so none is shown."],
  },
  {
    id: "akr",
    slug: "akr-express-tracking",
    name: "AKR Express",
    intro: "Enter the LR number from your AKR Express receipt to see which station the parcel is at and whether it has been delivered.",
    number: { what: "LR number", looksLike: "one letter, then six or seven digits", example: "A1234567" },
    statuses: [
      ["Booked at Origin Station", "The sender has handed it over at that AKR station."],
      ["Present at (station name)", "It is at that station. If it is the booking station, it hasn't left yet."],
      ["Delivered Successfully", "It has been handed over."],
    ],
    goodToKnow: [
      "LR stands for lorry receipt. It is the number on the paper given to the sender.",
      "AKR doesn't publish an expected delivery date, so none is shown.",
    ],
  },
  {
    id: "shreemaruti",
    slug: "shree-maruti-courier-tracking",
    name: "Shree Maruti Courier",
    intro: "Enter your Shree Maruti Courier AWB number to follow it from booking, through each hub, to delivery.",
    number: { what: "AWB number", looksLike: "14 digits", example: "12345678901234" },
    statuses: [
      ["Order is ready to be dispatched", "It is booked and waiting to be collected. It isn't on the move yet."],
      ["Shipment being processed at the InTransit Hub", "It is at the hub named on that scan."],
      ["Shipment departed from the InTransit Hub", "It has left that hub for the next one."],
      ["Shipment is out for delivery", "It is with the delivery person today."],
      ["Order has been delivered", "It has been handed over."],
    ],
    goodToKnow: ["A new booking can take several hours to appear. Until then you can still ask to be told when it does."],
  },
  {
    id: "shiprocket",
    slug: "shiprocket-tracking",
    name: "Shiprocket",
    intro: "Many online shops book their parcels through Shiprocket, which passes them to other couriers. Enter the AWB number the shop sent you.",
    number: { what: "AWB number", looksLike: "whatever the delivering courier uses, so its shape varies", example: "1234567890123" },
    statuses: [
      ["Pickup Scheduled", "Collection from the shop is booked but hasn't happened."],
      ["SHIPMENT OUTSCANNED TO NETWORK", "It has left a hub. It is not out for delivery yet."],
      ["Out For Delivery", "It is with the delivery person today."],
      ["Delivered", "It has been handed over."],
    ],
    goodToKnow: [
      "This only finds parcels booked through Shiprocket. If nothing comes up, try the delivering courier itself or auto-detect on the home page.",
      "The scan wording comes from whichever courier is carrying the parcel.",
    ],
  },
];

export function guideBySlug(slug: string): CourierGuide | undefined {
  return COURIER_GUIDES.find((g) => g.slug === slug);
}
