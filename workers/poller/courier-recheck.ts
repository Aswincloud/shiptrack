import type { D1Database } from "@cloudflare/workers-types";
import { getCarrier } from "../../src/carriers/registry";
import { CarrierError, trackOptionsFromEnv } from "../../src/carriers/types";
import { COSTLY_CARRIERS } from "../../src/carriers/validate";
import { lookupFailure } from "../../src/lib/counts";
import { noteCourier } from "../../src/lib/courier-health";

type Env = { DB: D1Database } & Parameters<typeof trackOptionsFromEnv>[0];

/**
 * Ask every courier whose last lookup failed about its known parcel (the
 * self-check's samples), once per run. That is one gentle request per 15
 * minutes, only during an outage: watches back off much further, so without it
 * "we can't reach them" could outlive the outage by hours.
 *
 * Not for couriers behind a captcha. Their notice goes away with the next
 * lookup that works, or an hour after the last one that didn't.
 */
export async function recheckFailingCouriers(env: Env): Promise<void> {
  const rows = await env.DB
    .prepare(
      `SELECT h.carrier, s.tracking_number AS sample FROM courier_health h
         JOIN self_checks s ON s.name = 'carrier:' || h.carrier
        WHERE h.fails > 0 AND s.tracking_number IS NOT NULL`,
    )
    .all<{ carrier: string; sample: string }>();
  await Promise.all(
    (rows.results ?? []).map(async ({ carrier: id, sample }) => {
      const carrier = getCarrier(id);
      if (!carrier || COSTLY_CARRIERS.has(id)) return;
      try {
        await carrier.track(sample, trackOptionsFromEnv(env));
        await noteCourier(env.DB, "poll_ok", id);
      } catch (err) {
        await noteCourier(env.DB, lookupFailure(err instanceof CarrierError ? err.code : "unknown"), id);
      }
    }),
  );
}
