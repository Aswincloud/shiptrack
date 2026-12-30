import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ParcelAnswer } from "@/app/components/ParcelAnswer";
import { Timeline } from "@/app/components/Timeline";
import type { TrackingResult } from "@/carriers/types";

const result = (over: Partial<TrackingResult>): TrackingResult => ({ carrier: "bluedart", trackingNumber: "77612345678", status: "in_transit", events: [], fetchedAt: "", ...over });
const text = (r: TrackingResult) => renderToStaticMarkup(createElement(ParcelAnswer, { result: r })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
const at = (description: string, location?: string, timestamp = "14 Dec 2020 17:45") => ({ timestamp, status: "in_transit" as const, description, location });

describe("the answer band", () => {
  it("says where it is, quotes the courier, and gives the expected date", () => {
    const t = text(result({ events: [at("Shipment Arrived At Hub", "Pune Hub")], estimatedDelivery: "15 Dec 2020" }));
    expect(t).toContain("It’s at the Pune hub");
    expect(t).toMatch(/Last scan 14 Dec 2020, 5:45 pm ?: “Shipment Arrived At Hub”\. Expected by 15 Dec 2020\./);
  });
  it("doesn't repeat the courier when it says the same, or promise a date once delivered", () => {
    const t = text(result({ status: "delivered", events: [{ ...at("Shipment Delivered", "Pune"), status: "delivered" }], estimatedDelivery: "15 Dec 2020" }));
    expect(t).toContain("Delivered in Pune");
    expect(t).not.toContain("“");
    expect(t).not.toContain("Expected");
  });
  it("says in plain words what a cryptic scan means", () => {
    const t = text(result({ status: "exception", events: [{ ...at("UD - for Consignee Rescheduled Delivery", "ARIYUR, TN"), status: "exception" }] }));
    expect(t).toMatch(/“UD - for Consignee Rescheduled Delivery”\. It wasn’t delivered\. The courier says the receiver asked for another day\./);
  });
  it("copes with no scans, no place and unreadable dates", () => {
    expect(text(result({ status: "unknown" }))).toBe("Update received");
    expect(text(result({ events: [at("In transit", undefined, "")] }))).toBe("On the way The courier says “In transit”.");
  });
  it("lists where each scan sent the parcel, not only where it was", () => {
    const list = (location: string, description = "Processed & Forwarded to Service Center") =>
      renderToStaticMarkup(createElement(Timeline, { events: [at(description, location)] })).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(list("Pondicherry hub, TN -to- KOTTAKUPPAM -VAN DELIVERY, TN")).toMatch(/Pondicherry hub .*Service Center To Kottakuppam Van Delivery/);
    // Nothing to add when there is one place, or the scan's own words name it.
    expect(list("Pondicherry hub, TN")).not.toContain(" To ");
    expect(list("Ahmedabad", "Despatched to Ahmedabad")).not.toContain(" To ");
  });
  it("escapes what the courier sent", () => {
    const html = renderToStaticMarkup(createElement(Timeline, { events: [at("<img src=x onerror=alert(1)>", "<b>Pune</b>")] }));
    expect(html).not.toMatch(/<img|<b>/);
  });
});
