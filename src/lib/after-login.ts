import { isCarrierId } from "@/carriers/names";
import { normaliseTrackingNumber, validTrackingNumber } from "@/carriers/validate";

// Someone looking at a parcel who goes off to sign up or sign in should come
// back to that parcel, not to an empty dashboard where they have to type the
// number again. The parcel travels as ?carrier=&tracking= through /signup,
// /login and /verify, and in a short-lived cookie across an OAuth round trip.
//
// Only a carrier id we know and a number in that carrier's own format are ever
// accepted, and the destination is always rebuilt here from those two values.
// Nothing takes a URL or a path, so this can't become an open redirect.

export interface Parcel {
  carrier: string;
  tracking: string;
}

export function parcelFrom(params: { get(name: string): string | null }): Parcel | null {
  const carrier = (params.get("carrier") ?? "").toLowerCase();
  const raw = params.get("tracking") ?? "";
  if (!isCarrierId(carrier) || !validTrackingNumber(carrier, raw)) return null;
  return { carrier, tracking: normaliseTrackingNumber(carrier, raw) };
}

/** `path` with the parcel added to its query, or unchanged when there is none. */
export function withParcel(path: string, parcel: Parcel | null): string {
  if (!parcel) return path;
  const q = new URLSearchParams({ carrier: parcel.carrier, tracking: parcel.tracking });
  return `${path}${path.includes("?") ? "&" : "?"}${q}`;
}

/** Where to go once signed in: back to the parcel, else the dashboard. */
export function afterLoginPath(parcel: Parcel | null): string {
  return parcel ? withParcel("/", parcel) : "/dashboard";
}

// --- OAuth round trip ---------------------------------------------------------
// The provider (or the login broker) only hands back its own state, so the
// parcel waits in a cookie scoped to the OAuth routes. SameSite=Lax is enough:
// the provider returns with a top-level GET.

const COOKIE = "shiptrack_after_login";
const COOKIE_ATTRS = "Path=/api/auth/oauth; HttpOnly; Secure; SameSite=Lax";

/** Set the parcel for this login, or drop one left over from an abandoned login. */
export function parcelCookie(parcel: Parcel | null): string {
  if (!parcel) return `${COOKIE}=; ${COOKIE_ATTRS}; Max-Age=0`;
  const value = encodeURIComponent(withParcel("", parcel).slice(1));
  return `${COOKIE}=${value}; ${COOKIE_ATTRS}; Max-Age=600`;
}

export function parcelFromCookie(cookies: { get(name: string): { value: string } | undefined }): Parcel | null {
  const raw = cookies.get(COOKIE)?.value;
  if (!raw) return null;
  // Next.js has already URL-decoded the value once; a second decode is harmless
  // here because carrier ids and tracking numbers never contain a "%".
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return null;
  }
  return parcelFrom(new URLSearchParams(decoded));
}
