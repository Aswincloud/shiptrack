// Carries the password someone just typed on /signup (or /login, for an
// account that still needs verifying) over to /verify in the SAME browser tab,
// so it can be sent with the emailed code. The server applies the password
// that arrives with the code, which keeps the choice with whoever holds the
// inbox rather than with whoever last submitted the sign-up form.
//
// Kept in sessionStorage only: per tab, gone when the tab closes, never sent to
// the server on its own, never in localStorage, a cookie or the URL. /verify
// takes it out as soon as it reads it (it then lives in React state only), and
// it is ignored if it is for another address or older than the code's lifetime.
// When it isn't there (another browser, a reload), /verify asks for a password.

const KEY = "shiptrack.verify.pw";
/** The emailed code lasts 10 minutes; a resend gives a fresh 10. */
export const CARRY_TTL_MS = 30 * 60 * 1000;

/** The slice of the Web Storage API used here, so tests can pass a fake. */
export type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function tabStorage(): KeyValueStorage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    // Storage blocked (privacy settings, sandboxed frame): /verify asks instead.
    return null;
  }
}

const norm = (email: string) => email.trim().toLowerCase();

/** Hold `password` for the verify step of `email` in this tab. Best effort. */
export function rememberSignupPassword(
  email: string,
  password: string,
  storage: KeyValueStorage | null = tabStorage(),
  now: number = Date.now(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify({ email: norm(email), password, at: now }));
  } catch {
    // Quota or blocked storage: /verify falls back to asking for a password.
    // Drop any earlier hand-off too, so a stale password is never sent instead.
    try {
      storage?.removeItem(KEY);
    } catch {
      // nothing more to do
    }
  }
}

/**
 * Return the password held for `email` and remove it from storage, or null if
 * there is none, it was for another address, or it is stale. Whatever is
 * stored is removed either way.
 */
export function takeSignupPassword(
  email: string,
  storage: KeyValueStorage | null = tabStorage(),
  now: number = Date.now(),
): string | null {
  if (!storage) return null;
  let raw: string | null = null;
  try {
    raw = storage.getItem(KEY);
    storage.removeItem(KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { email?: unknown; password?: unknown; at?: unknown };
    if (typeof v.password !== "string" || typeof v.email !== "string" || typeof v.at !== "number") return null;
    if (v.email !== norm(email)) return null;
    if (now - v.at > CARRY_TTL_MS) return null;
    return v.password;
  } catch {
    return null;
  }
}

/** Drop anything held (after a successful verify). */
export function clearSignupPassword(storage: KeyValueStorage | null = tabStorage()): void {
  try {
    storage?.removeItem(KEY);
  } catch {
    // nothing to do
  }
}
