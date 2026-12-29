import { describe, it, expect, afterEach, vi } from "vitest";
import { fixture, stubFetch } from "./helpers";

vi.mock("@opennextjs/cloudflare", () => ({ getCloudflareContext: () => ({ env: {} }) }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "cf-connecting-ip": "203.0.113.7" }),
  cookies: async () => ({ get: () => undefined }),
}));

import { generateMetadata } from "@/app/track/[carrier]/[tracking]/page";

afterEach(() => vi.unstubAllGlobals());

// The description is what WhatsApp, Slack and others show under a shared
// tracking link, which is how most of these links travel.
describe("the share preview of a tracking page", () => {
  it("gives the latest scan's time and the expected date as a person reads them", async () => {
    stubFetch([{ body: fixture("amazon", "in_transit_utc.json") }]);
    const meta = await generateMetadata({ params: Promise.resolve({ carrier: "amazon", tracking: "405123456789" }) });
    const description = String(meta.description);
    // Amazon's "Dec 2, 2026, 11:18:49 AM" is UTC; the scan was at 4:48 pm IST.
    expect(description).toContain("2 Dec 2026, 4:48 pm IST");
    expect(description).toContain("Expected delivery 9 Dec 2026.");
    // No machine timestamps.
    expect(description).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });
});
