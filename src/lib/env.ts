import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { D1Database } from "@cloudflare/workers-types";

export interface AppEnv {
  DB: D1Database;
  TOKEN_SECRET: string;
  RESEND_API_KEY: string;
  RESEND_FROM: string;
  APP_URL: string;
  ADMIN_TOKEN?: string;
  // Access policy — who may create an account here. Unset ⇒ "public" (open
  // signup, shiptrack's historical behavior). See emailAllowedForSite().
  ACCESS_MODE?: string; // "public" | "domain" | "owners"
  ACCESS_DOMAINS?: string; // comma-separated, used when ACCESS_MODE=domain
  OWNER_EMAILS?: string; // comma-separated allowlist, used when ACCESS_MODE=owners
  // Central OAuth broker (auth.aswincloud.com). When set, OAuth sign-in is
  // relayed through the broker instead of shiptrack's own provider clients.
  AUTH_BROKER_URL?: string; // e.g. https://auth.aswincloud.com
  RELAY_SECRET?: string; // per-site shared secret; verifies the broker's relay token
  // Per-provider clients (legacy / fallback when the broker isn't configured):
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  MICROSOFT_CLIENT_ID?: string;
  MICROSOFT_CLIENT_SECRET?: string;
  MICROSOFT_TENANT_ID?: string;
  DELHIVERY_API_TOKEN?: string;
  // General tracking relay (see relay/track-relay.py). Both set ⇒ TPC and
  // DTDC are fetched through it. TPC_RELAY_* are the older spellings.
  TRACK_RELAY_URL?: string;
  TRACK_RELAY_SECRET?: string;
  TPC_RELAY_URL?: string;
  TPC_RELAY_SECRET?: string;
  // WhatsApp alerts (Meta Cloud API). All optional: unset ⇒ the feature is
  // hidden in Settings and the poller never attempts a send. See README.
  WHATSAPP_PHONE_NUMBER_ID?: string;
  WHATSAPP_ACCESS_TOKEN?: string;
  WHATSAPP_TEMPLATE_NAME?: string;
  WHATSAPP_TEMPLATE_LANG?: string;
  WHATSAPP_TEMPLATE_HEADER_PARAM?: string;
  WHATSAPP_BUSINESS_NUMBER?: string;
  WHATSAPP_APP_SECRET?: string;
  WHATSAPP_WEBHOOK_VERIFY_TOKEN?: string;
  WHATSAPP_OTP_TEMPLATE_NAME?: string;
  WHATSAPP_OTP_TEMPLATE_LANG?: string;
  WHATSAPP_API_BASE?: string;
}

export function getEnv(): AppEnv {
  const { env } = getCloudflareContext();
  return env as unknown as AppEnv;
}

// Async variant — safe to call in async server components / layouts that
// would otherwise be statically prerendered. Returns null at build time when
// no Cloudflare context is available.
export async function getEnvAsync(): Promise<AppEnv | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return env as unknown as AppEnv;
  } catch {
    return null;
  }
}

/**
 * The Worker's waitUntil, for work that should finish after the response has
 * gone (an email whose sending time would otherwise show in how long the
 * reply took). Undefined where there is no Worker context to keep alive;
 * callers then do the work before answering.
 */
export function getWaitUntil(): ((promise: Promise<unknown>) => void) | undefined {
  try {
    const { ctx } = getCloudflareContext();
    return typeof ctx?.waitUntil === "function" ? ctx.waitUntil.bind(ctx) : undefined;
  } catch {
    return undefined;
  }
}
