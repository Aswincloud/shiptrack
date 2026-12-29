// The home page's courier list: what each courier's number looks like, and its
// page under /couriers if it has one. Kept apart from guides.ts so the home
// page doesn't ship every guide's text to the browser; tests/guides.test.ts
// checks the two agree and that no courier is missing.
export const COURIER_SHAPES: readonly { id: string; shape: string; slug?: string }[] = [
  { id: "stcourier", shape: "Digits, up to 11", slug: "st-courier-tracking" },
  { id: "tpc", shape: "Letters, then digits", slug: "professional-couriers-tracking" },
  { id: "bluedart", shape: "Digits, usually 11", slug: "blue-dart-tracking" },
  { id: "delhivery", shape: "11 to 14 digits", slug: "delhivery-tracking" },
  { id: "indiapost", shape: "Two letters, nine digits, IN" },
  { id: "dtdc", shape: "One letter among digits" },
  { id: "amazon", shape: "Digits, usually 12", slug: "amazon-shipping-tracking" },
  { id: "ekart", shape: "Four letters, ten digits", slug: "ekart-tracking" },
  { id: "franchexpress", shape: "11 digits", slug: "franch-express-tracking" },
  { id: "akr", shape: "One letter, six or seven digits", slug: "akr-express-tracking" },
  { id: "shreemaruti", shape: "14 digits", slug: "shree-maruti-courier-tracking" },
  { id: "shiprocket", shape: "Any courier’s number, from an online shop", slug: "shiprocket-tracking" },
];
