import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent } from "react";

/** The middle of the frame, in the drawing's units, and how many of them make a pixel. */
export interface View {
  x: number;
  y: number;
  unit: number;
}

// The drawing is about 590 by 640 units (20 to a degree). Closer than about
// 250 km across, its simplified coast shows its corners.
const WORLD = { width: 590, height: 640 };
const CLOSEST = 45;

export function clampView(v: View, width: number, height: number): View {
  const unit = Math.min(Math.max(v.unit, CLOSEST / width), Math.max(WORLD.width / width, WORLD.height / height) * 1.05);
  // Up to a quarter of the frame may lie beyond the country; when it all fits, it sits in the middle.
  const hold = (at: number, span: number, size: number) => (span >= size ? size / 2 : Math.min(Math.max(at, span / 4), size - span / 4));
  return { unit, x: hold(v.x, unit * width, WORLD.width), y: hold(v.y, unit * height, WORLD.height) };
}
/** Zoom so that the point under (px, py) stays where it is. */
export function zoomAt(v: View, factor: number, px: number, py: number, width: number, height: number): View {
  const { unit } = clampView({ ...v, unit: v.unit / factor }, width, height);
  const shift = v.unit - unit;
  return clampView({ unit, x: v.x + (px - width / 2) * shift, y: v.y + (py - height / 2) * shift }, width, height);
}

/**
 * Zooming and moving a drawing without getting in the way of the page: a plain
 * wheel and one finger still scroll it. Zoom with the buttons, a pinch, a
 * double-click, Ctrl or Cmd and the wheel, or the + and - keys; move by
 * dragging or with the arrows. One finger moves the map only once it is zoomed.
 */
export function useMapView(fit: (width: number, height: number) => View) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [own, setOwn] = useState<View | null>(null); // null: showing the whole route
  const height = Math.max(240, Math.min(380, Math.round(width * 0.62)));
  const view = own ?? fit(width, height);

  // What the listeners below need, as of the last render.
  const now = useRef({ view, width, height, moved: false });
  useEffect(() => {
    now.current = { view, width, height, moved: own !== null };
  });

  useEffect(() => {
    if (!box.current) return;
    const seen = new ResizeObserver(([e]) => setWidth(Math.round(e.contentRect.width)));
    seen.observe(box.current);
    return () => seen.disconnect();
  }, []);

  const set = useCallback((v: View) => {
    now.current.view = v;
    now.current.moved = true;
    setOwn(v);
  }, []);

  const frame = useRef(0);
  const stop = useCallback(() => cancelAnimationFrame(frame.current), []);
  useEffect(() => stop, [stop]);
  const glide = useCallback((to: View, done?: () => void) => {
    stop();
    const finish = () => { set(to); done?.(); };
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return finish();
    const from = now.current.view;
    const start = performance.now();
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 220);
      if (p === 1) return finish();
      const k = 1 - (1 - p) ** 3;
      const unit = from.unit * (to.unit / from.unit) ** k;
      // Move in step with the zoom, so the point zoomed on stays put.
      const along = Math.abs(to.unit - from.unit) < 1e-9 ? k : (unit - from.unit) / (to.unit - from.unit);
      set({ unit, x: from.x + (to.x - from.x) * along, y: from.y + (to.y - from.y) * along });
      frame.current = requestAnimationFrame(step);
    };
    frame.current = requestAnimationFrame(step);
  }, [set, stop]);

  const zoomTo = (factor: number, px?: number, py?: number) => {
    const n = now.current;
    glide(zoomAt(n.view, factor, px ?? n.width / 2, py ?? n.height / 2, n.width, n.height));
  };
  const reset = () => glide(fit(width, height), () => { now.current.moved = false; setOwn(null); });

  // Not React's onWheel: that one can't stop the browser zooming the page.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      stop();
      const r = el.getBoundingClientRect();
      const n = now.current;
      const lines = e.deltaMode === 1 ? 16 : 1;
      set(zoomAt(n.view, Math.exp(-Math.max(-60, Math.min(60, e.deltaY * lines)) * 0.01), e.clientX - r.left, e.clientY - r.top, n.width, n.height));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [set, stop]);

  const down = useRef(new Map<number, { x: number; y: number }>());
  const at = (e: PointerEvent | MouseEvent) => {
    const r = box.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const lift = (e: PointerEvent) => void down.current.delete(e.pointerId);
  const handlers = {
    tabIndex: 0,
    onPointerDown(e: PointerEvent<HTMLDivElement>) {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      stop();
      down.current.set(e.pointerId, at(e));
      // A finger that isn't moving the map is the page's to scroll with.
      if (e.pointerType === "mouse" || now.current.moved || down.current.size > 1) e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove(e: PointerEvent<HTMLDivElement>) {
      const was = down.current.get(e.pointerId);
      if (!was) return;
      const is = at(e);
      const n = now.current;
      const other = [...down.current].find(([id]) => id !== e.pointerId)?.[1];
      down.current.set(e.pointerId, is);
      if (other) {
        const apart = (p: { x: number; y: number }) => Math.max(20, Math.hypot(p.x - other.x, p.y - other.y));
        const [px, py] = [(is.x + other.x) / 2, (is.y + other.y) / 2];
        const next = zoomAt(n.view, apart(is) / apart(was), px, py, n.width, n.height);
        set(clampView({ ...next, x: next.x - ((is.x - was.x) / 2) * next.unit, y: next.y - ((is.y - was.y) / 2) * next.unit }, n.width, n.height));
      } else if (e.pointerType !== "touch" || n.moved) {
        if (is.x === was.x && is.y === was.y) return;
        set(clampView({ ...n.view, x: n.view.x - (is.x - was.x) * n.view.unit, y: n.view.y - (is.y - was.y) * n.view.unit }, n.width, n.height));
      }
    },
    onPointerUp: lift,
    onPointerCancel: lift,
    onPointerLeave: (e: PointerEvent<HTMLDivElement>) => { if (!e.currentTarget.hasPointerCapture(e.pointerId)) lift(e); },
    onDoubleClick(e: MouseEvent<HTMLDivElement>) {
      const p = at(e);
      zoomTo(1.8, p.x, p.y);
    },
    onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
      if (e.target !== e.currentTarget || e.ctrlKey || e.metaKey || e.altKey) return;
      const n = now.current;
      const move = { ArrowLeft: [-60, 0], ArrowRight: [60, 0], ArrowUp: [0, -60], ArrowDown: [0, 60] }[e.key];
      if (move) glide(clampView({ ...n.view, x: n.view.x + move[0] * n.view.unit, y: n.view.y + move[1] * n.view.unit }, n.width, n.height));
      else if (e.key === "+" || e.key === "=") zoomTo(1.8);
      else if (e.key === "-") zoomTo(1 / 1.8);
      else return;
      e.preventDefault();
    },
  };

  const limit = (unit: number) => clampView({ ...view, unit }, width || 1, height).unit;
  const maxed = view.unit <= limit(0) * 1.001 ? "in" : view.unit >= limit(Infinity) * 0.999 ? "out" : undefined;
  return { box, width, height, view, moved: own !== null, zoomBy: (f: number) => zoomTo(f), reset, maxed, handlers };
}
