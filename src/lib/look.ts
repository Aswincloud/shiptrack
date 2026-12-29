import { cookies } from "next/headers";

// Two looks for a while: the new one by default, and the old one for anyone
// who switches back (a button on every page, POST /api/look). Each switch adds
// one to the daily totals, so the admin page shows whether the old look is
// still wanted.
//
// Started 29 December 2026, to be reviewed about a month later. To end it:
// delete src/app/classic, src/app/api/look, LookSwitch and this file, and
// follow the type errors.
export type Look = "new" | "classic";

export const LOOK_COOKIE = "shiptrack_look";

export function parseLook(value: string | undefined): Look {
  return value === "classic" ? "classic" : "new";
}

export async function readLook(): Promise<Look> {
  return parseLook((await cookies()).get(LOOK_COOKIE)?.value);
}
