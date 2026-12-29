import { describe, expect, it } from "vitest";
import { COURIER_GUIDES, guideBySlug } from "@/carriers/guides";
import { getCarrier, listCarriers } from "@/carriers/registry";
import { COSTLY_CARRIERS, validTrackingNumber } from "@/carriers/validate";
import { detectCarriers } from "@/carriers/detect";
import { COURIER_SHAPES } from "@/carriers/shapes";
import sitemap from "@/app/sitemap";

describe("courier pages", () => {
  it("cover every courier except the ones that cost a captcha solve", () => {
    const want = listCarriers().map((c) => c.id).filter((id) => !COSTLY_CARRIERS.has(id));
    expect(COURIER_GUIDES.map((g) => g.id).sort()).toEqual(want.sort());
    for (const g of COURIER_GUIDES) expect(getCarrier(g.id)).toBeDefined();
  });

  it("have unique, clean addresses, all in the sitemap", () => {
    const slugs = COURIER_GUIDES.map((g) => g.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    const urls = sitemap().map((e) => e.url);
    for (const s of slugs) {
      expect(s).toMatch(/^[a-z]+(-[a-z]+)*-tracking$/);
      expect(urls).toContain(`https://shiptrack.aswincloud.com/couriers/${s}`);
    }
    expect(guideBySlug("constructor")).toBeUndefined();
  });

  it("show an example number that the courier's own format accepts", () => {
    for (const g of COURIER_GUIDES) {
      expect(validTrackingNumber(g.id, g.number.example), `${g.id} ${g.number.example}`).toBe(true);
      expect(detectCarriers(g.number.example), g.id).toContain(g.id);
    }
  });

  it("match the home page's list, which has every courier", () => {
    expect(COURIER_SHAPES.map((c) => c.id).sort()).toEqual(listCarriers().map((c) => c.id).sort());
    for (const c of COURIER_SHAPES) expect(c.slug, c.id).toBe(COURIER_GUIDES.find((g) => g.id === c.id)?.slug);
  });
});
