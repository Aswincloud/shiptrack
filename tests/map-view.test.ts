import { describe, expect, it } from "vitest";
import { clampView, zoomAt } from "@/app/components/useMapView";
import { allTowns } from "@/lib/map/locate";

const [W, H] = [600, 372];
const start = { x: 200, y: 400, unit: 0.4 };
const under = (v: typeof start, px: number, py: number) => [v.x + (px - W / 2) * v.unit, v.y + (py - H / 2) * v.unit];

describe("zooming the map", () => {
  it("keeps the point under the finger where it is", () => {
    const v = zoomAt(start, 1.8, 450, 100, W, H);
    expect(v.unit).toBeCloseTo(0.4 / 1.8);
    under(v, 450, 100).forEach((n, i) => expect(n).toBeCloseTo(under(start, 450, 100)[i]));
  });
  it("stops at both ends, without sliding sideways", () => {
    let v = start;
    for (let i = 0; i < 30; i++) v = zoomAt(v, 2, 0, 0, W, H);
    expect(v.unit * W).toBeCloseTo(45);
    expect(zoomAt(v, 2, 0, 0, W, H)).toEqual(v);
    for (let i = 0; i < 30; i++) v = zoomAt(v, 0.5, 300, 186, W, H);
    expect(v.unit * H).toBeGreaterThanOrEqual(640); // all of India, north to south
    expect(v.unit * W).toBeGreaterThanOrEqual(590);
    expect(v).toMatchObject({ x: 295, y: 320 }); // in the middle
    expect(zoomAt(v, 0.5, 0, 0, W, H)).toEqual(v);
  });
  it("can't be dragged off into nothing", () => {
    expect(clampView({ x: -900, y: 9000, unit: 0.4 }, W, H)).toMatchObject({ x: 60, y: 640 - 37.2 });
  });
  it("has smaller towns to show, biggest first", () => {
    expect(allTowns().length).toBeGreaterThan(2900);
    expect(allTowns()[0].name).toBe("Mumbai");
  });
});
