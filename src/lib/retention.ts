// How long a delivered or returned parcel is kept before the poller deletes it,
// with its scan history. Shared by the poller, the parcel list ("Kept until")
// and the privacy page, so the promise and the behaviour can't drift apart.

const DAY_SECONDS = 24 * 60 * 60;

/** On an account: long enough to look back at last year's parcel. */
export const ACCOUNT_KEEP_DAYS = 365;
/** Asked for without an account: nobody can look it up again, so it goes soon. */
export const GUEST_KEEP_DAYS = 7;

export const ACCOUNT_KEEP_SECONDS = ACCOUNT_KEEP_DAYS * DAY_SECONDS;
export const GUEST_KEEP_SECONDS = GUEST_KEEP_DAYS * DAY_SECONDS;

/** When an account's finished parcel will be deleted. */
export function keptUntil(completedAt: number): Date {
  return new Date((completedAt + ACCOUNT_KEEP_SECONDS) * 1000);
}
