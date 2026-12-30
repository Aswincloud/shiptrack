"use client";

import dynamic from "next/dynamic";
import type { TrackingResult } from "@/carriers/types";
import { routeOf } from "@/lib/journey";

// The outline of India and its towns are about 50 KB, so they are fetched only
// once there is a journey to draw.
const Drawing = dynamic(() => import("./RouteMapDrawing"), { ssr: false, loading: () => <div className="route-map" style={{ minHeight: 240 }} /> });

/** The journey on a map, for a parcel seen in at least two places. */
export function RouteMap({ result }: { result: TrackingResult }) {
  const towns = routeOf(result).filter((n) => n.name !== "Delivery" && n.name !== "Delivered");
  return towns.length < 2 ? null : <Drawing key={`${result.carrier} ${result.trackingNumber}`} result={result} />;
}
