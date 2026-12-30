"use client";

import { useMemo } from "react";
import type { TrackingResult } from "@/carriers/types";
import { INDIA, STATES } from "@/lib/map/india";
import { allTowns, landmarks, mapRoute, type MapRoute } from "@/lib/map/locate";
import { useMapView } from "./useMapView";

// The outline and towns come with this file, so load it through RouteMap.

/** At least this much country around a short journey: 6.5 degrees, about 700 km. */
const MIN_SPAN = 130;
/** With less country than this across the frame, smaller towns are named too: 5.5 degrees, about 600 km. */
const CLOSE_SPAN = 110;
type Box = [left: number, top: number, right: number, bottom: number];
const hits = (a: Box, b: Box) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];

export default function RouteMapDrawing({ result }: { result: TrackingResult }) {
  const route = useMemo(() => mapRoute(result), [result]);
  return route ? <Drawing {...route} /> : null;
}

function Drawing({ points, missing }: MapRoute) {
  const { box, width, height, view, moved, zoomBy, reset, maxed, handlers } = useMapView((w, h) => {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // Units of the drawing to a pixel, with room at the edges for the names.
    const unit = Math.max((right - left) / Math.max(w - 190, 60), (bottom - top) / (h - 90), MIN_SPAN / Math.max(w, 320));
    return { x: (left + right) / 2, y: (top + bottom) / 2, unit };
  });
  const { unit } = view;
  const px = (x: number, y: number): [number, number] => [width / 2 + (x - view.x) / unit, height / 2 + (y - view.y) / unit];
  const inFrame = (x: number, y: number, edge = 6) => x > edge && y > edge && x < width - edge && y < height - edge;

  // Names: the parcel's towns first, each where it fits; a landmark only if it does.
  const taken: Box[] = points.map((p) => px(p.x, p.y)).map(([x, y]) => [x - 9, y - 9, x + 9, y + 9]);
  // The line too, in short steps, but not right at a stop, whose name sits there.
  points.slice(1).forEach((p, i) => {
    const [ax, ay] = px(points[i].x, points[i].y);
    const [bx, by] = px(p.x, p.y);
    const steps = Math.floor(Math.hypot(bx - ax, by - ay) / 8);
    for (let n = 2; n < steps - 1; n++) {
      const [x, y] = [ax + ((bx - ax) * n) / steps, ay + ((by - ay) * n) / steps];
      if (inFrame(x, y, -4)) taken.push([x - 2, y - 2, x + 2, y + 2]);
    }
  });
  if (width > 0) taken.push([width - 52, 0, width, 94]); // the zoom buttons
  if (moved) taken.push([width - 124, 90, width, 136]);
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
    return inFrame(x, y, -10) ? [{ ...p, x, y, label: place(p.name, x, y, 15, true) }] : [];
  });
  // Closer in there is room for smaller towns, and a reason to show them.
  let room = 28;
  const around = [...landmarks(), ...(unit * width < CLOSE_SPAN ? allTowns() : [])].flatMap((c) => {
    if (room === 0) return [];
    const [x, y] = px(c.x, c.y);
    const dot: Box = [x - 3, y - 3, x + 3, y + 3];
    if (!inFrame(x, y) || seen.has(c.name) || taken.some((t) => hits(t, dot))) return [];
    const label = place(c.name, x, y, 13, false);
    if (!label) return [];
    room--;
    seen.add(c.name);
    taken.push(dot);
    return [{ name: c.name, x, y, label }];
  });
  const line = (ps: typeof points) => ps.map((p) => px(p.x, p.y).map((n) => n.toFixed(1)).join()).join(" ");
  const done = points.filter((p) => p.state !== "next");
  const ahead = points.length > done.length ? points.slice(-2) : [];

  return (
    <figure className="route-map">
      <div ref={box} className="frame" style={{ height, touchAction: moved ? "none" : "pan-y" }} {...handlers}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={`Map of the journey: ${points.map((p) => p.name).join(", ")}`}>
            <g transform={`translate(${width / 2} ${height / 2}) scale(${1 / unit}) translate(${-view.x} ${-view.y})`}>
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
        <div className="zoom" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
          <button type="button" onClick={() => zoomBy(1.8)} disabled={maxed === "in"} aria-label="Zoom in" title="Zoom in">+</button>
          <button type="button" onClick={() => zoomBy(1 / 1.8)} disabled={maxed === "out"} aria-label="Zoom out" title="Zoom out">−</button>
          {moved && <button type="button" className="whole" onClick={reset}>Whole route</button>}
        </div>
      </div>
      <figcaption>
        Straight lines between the towns the courier named, not the road it took.
        {missing && ` Its latest stop, ${missing}, isn’t on our map.`} Towns from <a href="https://www.geonames.org/">GeoNames</a>.
      </figcaption>
    </figure>
  );
}
