import { isCarrierId } from "@/carriers/names";

// Parcels looked up in this browser, newest first. They stay here: nothing is
// sent to or stored on the server, so there is no list of who looked at what.
// Every access is guarded, since storage can be blocked, full or edited.

export interface RecentParcel {
  carrier: string;
  tracking: string;
  /** What the page answered then ("On the way to Pondicherry"). */
  answer: string;
  /** When it was looked up, ms since 1970. */
  at: number;
}

const KEY = "shiptrack:recent";
const MAX = 8;
const CHANGED = "shiptrack:recent-changed";
const NONE: RecentParcel[] = [];

export function parseRecent(raw: string | null): RecentParcel[] {
  if (!raw) return NONE;
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return NONE;
    const ok = list.filter(
      (p): p is RecentParcel =>
        !!p && typeof p.carrier === "string" && isCarrierId(p.carrier) && typeof p.tracking === "string" && /^[A-Za-z0-9-]{4,40}$/.test(p.tracking) &&
        typeof p.answer === "string" && Number.isFinite(p.at) && Math.abs(p.at) < 8.64e15,
    );
    return ok.length ? ok.slice(0, MAX) : NONE;
  } catch {
    return NONE;
  }
}

/** The list with `p` at the top, once. */
export function withRecent(list: RecentParcel[], p: RecentParcel): RecentParcel[] {
  return [p, ...withoutRecent(list, p)].slice(0, MAX);
}
export function withoutRecent(list: RecentParcel[], p: Pick<RecentParcel, "carrier" | "tracking">): RecentParcel[] {
  return list.filter((x) => x.carrier !== p.carrier || x.tracking !== p.tracking);
}

function read(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}
function write(list: RecentParcel[]) {
  try {
    if (list.length === 0) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage blocked or full: the page works without the list.
  }
  window.dispatchEvent(new Event(CHANGED));
}

export const rememberParcel = (p: RecentParcel) => write(withRecent(parseRecent(read()), p));
export const forgetParcel = (p: RecentParcel) => write(withoutRecent(parseRecent(read()), p));
export const forgetAllParcels = () => write([]);

// For useSyncExternalStore, which needs the same array back until it changes.
let seen: { raw: string | null; list: RecentParcel[] } = { raw: null, list: NONE };
export function recentParcels(): RecentParcel[] {
  const raw = read();
  if (raw !== seen.raw) seen = { raw, list: parseRecent(raw) };
  return seen.list;
}
export const noRecentParcels = () => NONE;
export function onRecentChange(tell: () => void): () => void {
  window.addEventListener(CHANGED, tell);
  window.addEventListener("storage", tell); // another tab
  return () => {
    window.removeEventListener(CHANGED, tell);
    window.removeEventListener("storage", tell);
  };
}
