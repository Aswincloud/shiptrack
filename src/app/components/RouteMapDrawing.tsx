"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { TrackingResult } from "@/carriers/types";
import { INDIA, STATES } from "@/lib/map/india";
import { landmarks, mapRoute } from "@/lib/map/locate";

// The outline and towns come with this file, so load it through RouteMap.

/** At least this much country around a short journey: 6.5 degrees, about 700 km. */
const MIN_SPAN = 130;
type Box = [left: number, top: number, right: number, bottom: number];
const hits = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

export default function RouteMapDrawing({ result }: { result: TrackingResult }) {
  const route = useMemo(() => mapRoute(result), [result]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!box.current) return;
    const seen = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);
  if (!route) return null;
  const { points, missing } = route;

  const height = Math.max(240, Math.min(380, Math.round(width * 0.62)));
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  // Units of the drawing to a pixel, with room at the edges for the names.
  const unit = Math.max((right - left) / Math.max(width - 190, 60), (bottom - top) / (height - 90), MIN_SPAN / Math.max(width, 320));
  const px = (x: number, y: number): [number, number] => [width / 2 + (x - (left + right) / 2) / unit, height / 2 + (y - (top + bottom) / 2) / unit];

  // Names: the parcel's towns first, each where it fits; a landmark only if it does.
  const taken: Box[] = points.map((p) => px(p.x, p.y)).map(([x, y]) => [x - 9, y - 9, x + 9, y + 9]);
  // The line too, in short steps, but not right at a stop, whose name sits there.
  points.slice(1).forEach((p, i) => {
    const [ax, ay] = px(points[i].x, points[i].y);
    const [bx, by] = px(p.x, p.y);
    const steps = Math.floor(Math.hypot(bx - ax, by - ay) / 8);
    for (let n = 2; n < steps - 1; n++) {
      const [x, y] = [ax + ((bx - ax) * n) / steps, ay + ((by - ay) * n) / steps];
      taken.push([x - 2, y - 2, x + 2, y + 2]);
    }
  });
  const place = (name: string, x: number, y: number, size: number, must: boolean) => {
    const w = name.length * size * 0.56;
    const h = size * 1.15;
    const spots: { x: number; y: number; anchor: "start" | "end" | "middle"; box: Box }[] = [
      { x: x + 13, y: y + size * 0.35, anchor: "start", box: [x + 11, y - h / 2, x + 13 + w, y + h / 2] },
      { x: x - 13, y: y + size * 0.35, anchor: "end", box: [x - 13 - w, y - h / 2, x - 11, y + h / 2] },
      { x, y: y - 14, anchor: "middle", box: [x - w / 2, y - 14 - h, x + w / 2, y - 11] },
      { x, y: y + 13 + size, anchor: "middle", box: [x - w / 2, y + 11, x + w / 2, y + 13 + h] },
    ];
    const free = spots.find((s) => s.box[0] > 2 && s.box[2] < width - 2 && s.box[1] > 2 && s.box[3] < height - 2 && !taken.some((t) => hits(t, s.box)));
    const spot = free ?? (must ? spots[0] : undefined);
    if (spot) taken.push(spot.box);
    return spot;
  };
  const seen = new Set<string>();
  const stops = [...points].reverse().flatMap((p) => {
    if (seen.has(p.name)) return [];
    seen.add(p.name);
    const [x, y] = px(p.x, p.y);
    return [{ ...p, x, y, label: place(p.name, x, y, 15, true) }];
  });
  const around = landmarks().flatMap((c) => {
    const [x, y] = px(c.x, c.y);
    const dot: Box = [x - 3, y - 3, x + 3, y + 3];
    if (seen.has(c.name) || x < 6 || y < 6 || x > width - 6 || y > height - 6 || taken.some((t) => hits(t, dot))) return [];
    const label = place(c.name, x, y, 13, false);
    return label ? [{ name: c.name, x, y, label }] : [];
  });
  const line = (ps: typeof points) => ps.map((p) => px(p.x, p.y).map((n) => n.toFixed(1)).join()).join(" ");
  const done = points.filter((p) => p.state !== "next");
  const ahead = points.length > done.length ? points.slice(-2) : [];

  return (
    <figure className="route-map">
      <div ref={box} style={{ height }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={`Map of the journey: ${points.map((p) => p.name).join(", ")}`}>
            <g transform={`translate(${width / 2} ${height / 2}) scale(${1 / unit}) translate(${-(left + right) / 2} ${-(top + bottom) / 2})`}>
              <path className="land" d={INDIA} />
              <path className="states" d={STATES} />
              <path className="coast" d={INDIA} />
            </g>
            {around.map((c) => (
              <g key={c.name} className="around">
                <circle cx={c.x} cy={c.y} r={2.5} />
                <text x={c.label.x - (c.label.anchor === "start" ? 6 : c.label.anchor === "end" ? -6 : 0)} y={c.label.y} textAnchor={c.label.anchor}>{c.name}</text>
              </g>
            ))}
            {done.length > 1 && <polyline points={line(done)} />}
            {ahead.length > 0 && <polyline className="ahead" points={line(ahead)} />}
            {stops.map((p) => (
              <g key={p.name} className={p.state}>
                {p.state === "here" ? (
                  <>
                    <rect x={p.x - 10} y={p.y - 10} width={20} height={20} rx={4} />
                    <rect className="tape" x={p.x - 2.5} y={p.y - 10} width={5} height={20} />
                  </>
                ) : (
                  <circle cx={p.x} cy={p.y} r={6} />
                )}
                {p.label && <text x={p.label.x} y={p.label.y} textAnchor={p.label.anchor}>{p.name}</text>}
              </g>
            ))}
          </svg>
        )}
      </div>
      <figcaption>
        Straight lines between the towns the courier named, not the road it took.
        {missing && ` Its latest stop, ${missing}, isn’t on our map.`} Towns from <a href="https://www.geonames.org/">GeoNames</a>.
      </figcaption>
    </figure>
  );
}
