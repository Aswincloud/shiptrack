import { describe, it, expect, afterEach, vi } from "vitest";
import { readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { displayStatus, tidyDescription } from "@/lib/status";
import { statusChangeEmail } from "@/lib/email";
import { emailResend } from "@/notifiers/email-resend";
import { shouldNotifyWhatsapp } from "@/notifiers/whatsapp";
import { getCarrier } from "@/carriers/registry";
import { fixture, stubFetch } from "./helpers";

afterEach(() => vi.unstubAllGlobals());

// [status, real carrier wording, expected label]
const CASES: [string, string, string][] = [
  // pending: "Awaiting pickup" only when the scan says so.
  ["pending", "Shipping label created", "Label created"], // Amazon (the reported card)
  ["pending", "Shipment Created", "Label created"], // Ekart
  ["pending", "Manifested", "Label created"], // Delhivery
  ["pending", "Order Has been Confirmed", "Order confirmed"], // Shree Maruti
  ["pending", "Pickup Employee Is Out To P/U Shipment", "Awaiting pickup"], // Blue Dart (the reported AWB)
  ["pending", "Out For Pickup", "Awaiting pickup"],
  ["pending", "Pickup Scheduled", "Awaiting pickup"],
  ["pending", "PickupScheduled", "Awaiting pickup"], // Amazon code
  ["pending", "Order is ready to be dispatched", "Awaiting pickup"], // Shree Maruti
  ["pending", "Pickup failed - seller not available", "Pickup failed"],
  ["picked_up", "Booked at Origin Station", "Booked"], // AKR
  ["picked_up", "Shipment Picked Up", "Picked up"], // Blue Dart
  ["picked_up", "PICK UP SCAN ON FIELD", "Picked up"], // Shiprocket
  ["in_transit", "Received at Tiruvannamalai", "Arrived at hub"], // TPC
  ["in_transit", "Recieved at Pune - BRD", "Arrived at hub"], // TPC spelling
  ["in_transit", "Present at Chennai Thousand Lights", "Arrived at hub"], // AKR
  ["in_transit", "Shipment being processed at the InTransit Hub BENGALURU HSR HUB", "Arrived at hub"], // Shree Maruti
  ["in_transit", "Shipment departed from the InTransit Hub BENGALURU HSR HUB", "Departed hub"],
  ["in_transit", "Despatched to Tiruvannamalai - MTP", "Departed hub"], // TPC
  ["in_transit", "SHIPMENT OUTSCANNED TO NETWORK", "Departed hub"], // Shiprocket
  ["in_transit", "Processed & Forwarded to Hub", "Departed hub"], // Franch
  ["in_transit", "Network Delay, Will Impact Delivery", "Delayed"], // Blue Dart
  ["in_transit", "Added to Bag", "In transit"], // Delhivery
  ["out_for_delivery", "Out for Delivery - Area : PON", "Out for delivery"], // TPC
  ["out_for_delivery", "Shipment is out for delivery", "Out for delivery"], // Shree Maruti
  ["delivered", "Delivered at Pondy Villiyanur", "Delivered"], // AKR
  ["delivered", "Delivered to consignee", "Delivered"],
  ["exception", "UD - for Consignee Rescheduled Delivery", "Delivery rescheduled"], // ST Courier
  ["exception", "UD - Door Locked", "Recipient unavailable"], // Franch
  ["exception", "Delivery rejected", "Refused by recipient"], // Amazon
  ["exception", "Delivery attempted", "Delivery attempted"],
  ["exception", "Address incomplete", "Address issue"],
  ["returned", "Return initiated", "Return initiated"],
  ["returned", "RTO In Transit", "Returning to sender"],
  ["returned", "Returned to shipper", "Returned to sender"],
];

describe("displayStatus", () => {
  it.each(CASES)("%s + %j -> %j", (status, desc, label) => {
    expect(displayStatus(status, desc)).toBe(label);
  });

  it("never says 'Awaiting pickup' unless the scan does", () => {
    for (const desc of ["Shipping label created", "Order Has been Confirmed", "Manifested", "Shipment Created"]) {
      expect(displayStatus("pending", desc)).not.toBe("Awaiting pickup");
    }
  });

  it("shows the carrier's own words when no rule recognises them", () => {
    expect(displayStatus("in_transit", "Call placed to consignee")).toBe("Call placed to consignee");
    // A remark carried forward under an earlier status can't contradict itself.
    expect(displayStatus("out_for_delivery", "Consignee requested future delivery")).toBe("Consignee requested future delivery");
    expect(displayStatus("unknown", "SHIPMENT SHORTAGE")).toBe("Shipment shortage");
    expect(displayStatus("unknown", "inscanned_at_cp")).toBe("Inscanned at cp");
  });

  it("falls back to a stage label only when there is no scan text", () => {
    expect(displayStatus("pending")).toBe("Not picked up yet");
    expect(displayStatus("in_transit", "  ")).toBe("In transit");
    expect(displayStatus("exception", null)).toBe("Delivery issue");
    expect(displayStatus("unknown")).toBe("Update received");
  });

  it("reads non-shipment states as themselves", () => {
    expect(displayStatus("cancelled")).toBe("Cancelled");
    expect(displayStatus("awaiting confirmation")).toBe("Awaiting confirmation");
  });

  it("shortens long carrier text at a word boundary", () => {
    const t = tidyDescription("Shipment held at destination due to regulatory paperwork pending");
    expect(t.length).toBeLessThanOrEqual(41);
    expect(t.endsWith("…")).toBe(true);
  });

  it("labels every scan in every carrier fixture: non-empty, no underscores", async () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
    const samples: Record<string, [string, string]> = {
      tpc: ["in_transit.txt", "PON8334106"],
      franchexpress: ["in_transit.json", "22638510764"],
      akr: ["delivered.json", "A3983104"],
      shreemaruti: ["delivered.json", "26000000000001"],
      amazon: ["in_transit_utc.json", "405123456789"],
    };
    for (const carrier of readdirSync(dir)) {
      const s = samples[carrier];
      if (!s) continue;
      stubFetch([{ body: fixture(carrier, s[0]) }]);
      const r = await getCarrier(carrier)!.track(s[1]);
      for (const e of r.events) {
        const label = displayStatus(e.status, e.description);
        expect(label, `${carrier}: ${e.description}`).not.toBe("");
        expect(label, `${carrier}: ${e.description}`).not.toContain("_");
      }
      vi.unstubAllGlobals();
    }
  });
});

describe("alerts are unchanged", () => {
  it("WhatsApp still fires only on the same milestones", () => {
    for (const s of ["picked_up", "out_for_delivery", "delivered", "exception", "returned"]) expect(shouldNotifyWhatsapp(s, false)).toBe(true);
    for (const s of ["pending", "in_transit", "unknown"]) expect(shouldNotifyWhatsapp(s, false)).toBe(false);
    expect(shouldNotifyWhatsapp("pending", true)).toBe(true);
  });

  // A self-hosted copy's alerts used to send readers to shiptrack.aswincloud.com.
  it("alert email links go to the site that sent it", async () => {
    const sent: { html: string; text: string }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body));
      return { ok: true, status: 200, text: async () => "" } as unknown as Response;
    }));
    try {
      await emailResend.send(
        { RESEND_API_KEY: "k", RESEND_FROM: "Parcels <a@parcels.example>", APP_URL: "https://parcels.example/" },
        {
          to: "owner@example.com",
          watch: { carrier: "bluedart", tracking_number: "77612345678", label: null } as never,
          oldStatus: null,
          newStatus: "in_transit",
          event: { timestamp: "2026-12-13T09:15:00Z", status: "in_transit", description: "Arrived at hub" },
          unsubscribeUrl: "https://parcels.example/api/watches/unsubscribe?token=t",
        },
      );
    } finally {
      vi.unstubAllGlobals();
    }
    const { html, text } = sent[0];
    expect(html).toContain('href="https://parcels.example/track/bluedart/77612345678"');
    expect(html).toContain('href="https://parcels.example/dashboard"');
    expect(html).toContain('href="https://parcels.example/faq"');
    expect(text).toContain("Track: https://parcels.example/track/bluedart/77612345678");
    expect(html + text).not.toContain("shiptrack.aswincloud.com");
    // Without a usable address the hosted site is still the fallback.
    const base = { trackingNumber: "77612345678", carrier: "bluedart", label: null, unsubscribeUrl: "https://x/u", oldStatus: null, newStatus: "in_transit", description: "Arrived" };
    expect(statusChangeEmail(base).html).toContain('href="https://shiptrack.aswincloud.com/track/bluedart/77612345678"');
    expect(statusChangeEmail({ ...base, appUrl: 'javascript:alert(1)//"' }).html).toContain('href="https://shiptrack.aswincloud.com/track/');
  });

  it("email subject uses the scan's label; pill colour still follows the status", () => {
    const base = { trackingNumber: "376175227499", carrier: "amazon", label: null, unsubscribeUrl: "https://x/u", timestamp: "2026-12-13T09:15:00Z" };
    const e = statusChangeEmail({ ...base, oldStatus: null, newStatus: "pending", description: "Shipping label created" });
    expect(e.subject).toBe("376175227499: Label created");
    expect(e.html).not.toMatch(/Awaiting pickup|>Pending</);
    expect(e.html).toContain('bgcolor="#cfe2ea"'); // still waiting
    const p = statusChangeEmail({ ...base, oldStatus: "pending", newStatus: "pending", description: "Out For Pickup" });
    expect(p.html).toContain("Awaiting pickup");
    expect(p.html).toContain("Before that: Not picked up yet");
    const d = statusChangeEmail({ ...base, carrier: "bluedart", oldStatus: "in_transit", newStatus: "delivered", headline: "Delivered in Puducherry", description: "POD uploaded", location: "Chennai" });
    expect(d.subject).toBe("376175227499: Delivered in Puducherry");
    // A retry has no history: the scan's place must not pass for the delivery's.
    expect(statusChangeEmail({ ...base, oldStatus: null, newStatus: "delivered", description: "POD uploaded", location: "Chennai" }).subject).toBe("376175227499: Delivered");
    expect(d.html).toContain('bgcolor="#17784d"');
    const x = statusChangeEmail({ ...base, label: "<b>gift</b>", oldStatus: null, newStatus: "in_transit", description: "<img src=x>", location: "<i>Pune</i>" });
    expect(x.html).not.toMatch(/<img|<i>|<b>gift/);
  });
});
