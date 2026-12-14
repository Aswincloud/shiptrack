import { Notifier, NotifierError } from "./types";
import { getCarrier } from "@/carriers/registry";
import { displayStatus } from "@/lib/status";
import { formatEventTime } from "@/lib/dates";
import { sendTrackingUpdate, whatsappConfigured, WhatsAppError } from "@/lib/whatsapp";

// Statuses worth a WhatsApp message. Email gets every new scan; WhatsApp is
// billed per message and interrupts a phone, so it only fires on the moments a
// person actually acts on. In-transit hops ("Vehicle Departed", "Bag Received")
// are deliberately excluded.
export const WHATSAPP_MILESTONES: ReadonlySet<string> = new Set([
  "picked_up",
  "out_for_delivery",
  "delivered",
  "exception",
  "returned",
]);

/**
 * Whether a new scan warrants a WhatsApp message. Milestones always; and the
 * very first scan a watch ever sees, whatever its status — that is the
 * "tell me when it appears" moment a not-found-yet watch exists for, and it
 * is usually a plain in-transit hop.
 */
export function shouldNotifyWhatsapp(status: string, isFirstScan: boolean): boolean {
  return isFirstScan || WHATSAPP_MILESTONES.has(status);
}

export const whatsappMeta: Notifier = {
  id: "whatsapp",
  name: "WhatsApp (Meta Cloud API)",
  async send(env, payload) {
    if (!whatsappConfigured(env)) {
      throw new NotifierError("WhatsApp not configured", "not_configured");
    }
    const w = payload.watch;
    const carrierName = getCarrier(w.carrier)?.name ?? w.carrier;
    const desc = (payload.event.description ?? "").trim();
    // Same label as the site and email, from this scan's wording. It is also
    // the header, which is what the lock-screen preview shows.
    const status = displayStatus(payload.newStatus, desc);
    // Avoid "Delivered · Delivered" and "Call placed… · Call placed to
    // consignee": when the label is (part of) the carrier's own wording, send
    // the wording once.
    const d = desc.toLowerCase();
    const echoes = d.includes(status.toLowerCase()) || d.startsWith(status.replace(/…$/, "").toLowerCase());
    const statusText = desc ? (echoes ? desc : `${status} · ${desc}`) : status;

    try {
      await sendTrackingUpdate(env, payload.to, {
        name: payload.recipientName ?? "",
        shipment: w.label ? `${w.label} (${w.tracking_number})` : w.tracking_number,
        // The template prefixes {{3}} with 📍; when the scan has no location the
        // carrier name is the most useful thing to put there.
        location: payload.event.location || carrierName,
        time: formatEventTime(payload.event.timestamp) || "just now",
        status: statusText,
        headline: status,
      });
    } catch (err) {
      if (err instanceof WhatsAppError) {
        throw new NotifierError(err.message, err.code === "not_configured" ? "not_configured" : "send_failed");
      }
      throw new NotifierError(err instanceof Error ? err.message : "WhatsApp send failed", "send_failed");
    }
  },
};
