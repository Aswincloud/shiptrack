import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { generateOtp, hashOtp } from "@aswincloud/auth/d1";
import { getEnv } from "@/lib/env";
import { getCarrier } from "@/carriers/registry";
import {
  countAllPhoneOtpSendsSince,
  countGuestWatchesForPhoneSince,
  countPhoneOtpSendsForPhoneSince,
  countPhoneOtpSendsForUserSince,
  findActiveGuestWatchForPhone,
  findGuestPhoneOtp,
  insertGuestPhoneOtp,
  recordPhoneOtpSend,
  MAX_GUEST_OTP_SENDS_PER_HOUR,
  MAX_GUEST_OTP_SENDS_PER_IP_PER_DAY,
  MAX_GUEST_WATCHES_PER_PHONE_PER_DAY,
  MAX_PHONE_OTP_SENDS_PER_PHONE_PER_DAY,
  PHONE_OTP_RESEND_COOLDOWN_SECONDS,
  PHONE_OTP_TTL_SECONDS,
} from "@/lib/db";
import { formatPhoneForDisplay, normalizePhone, sendOtp, whatsappOtpConfigured, WhatsAppError } from "@/lib/whatsapp";
import { validTrackingNumber, normaliseTrackingNumber } from "@/carriers/validate";
import { LIMITS, clientIp, take, takeAll } from "@/lib/rate-limit";
import { count } from "@/lib/counts";

export const dynamic = "force-dynamic";

// Guest WhatsApp alerts, step 1: a signed-out visitor on a "not found yet"
// page types their number; we send a one-time code via the shiptrack_verify
// template. Every send is a billed message triggered anonymously, so it is
// limited per number, per visitor IP, and site-wide per hour, with a resend
// cooldown — and the most a wrong number can ever receive is a code.

const Body = z.object({
  phone: z.string().max(32),
  carrier: z.string().min(1).max(32),
  trackingNumber: z.string().min(4).max(40),
  label: z.string().max(80).optional(),
});

export async function POST(req: NextRequest) {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET || !whatsappOtpConfigured(env)) {
    return NextResponse.json({ error: "not_configured" }, { status: 503 });
  }
  const json = await req.json().catch(() => null);
  const parsed = Body.safeParse(json);
  if (!parsed.success) return NextResponse.json({ error: "invalid_input" }, { status: 400 });
  const carrier = parsed.data.carrier.toLowerCase();
  if (!getCarrier(carrier)) return NextResponse.json({ error: "carrier_not_supported" }, { status: 400 });
  if (!validTrackingNumber(carrier, parsed.data.trackingNumber)) {
    return NextResponse.json({ error: "invalid_tracking_number" }, { status: 400 });
  }
  const trackingNumber = normaliseTrackingNumber(carrier, parsed.data.trackingNumber);
  const phone = normalizePhone(parsed.data.phone);
  if (!phone) return NextResponse.json({ error: "invalid_phone" }, { status: 400 });

  const now = Math.floor(Date.now() / 1000);
  // cf-connecting-ip only (never the client-controlled x-forwarded-for), with
  // IPv6 reduced to its /64 so one connection is one subject.
  const ip = clientIp(req);
  const ipKey = `guest:${ip}`;
  const dayAgo = now - 86400;
  // Per-IP limit first, so the "already watching" answer below can't be used
  // as a free, unlimited lookup of which numbers watch which shipments.
  // Every request spends this budget, including ones that stop at
  // "already_watching", which the send counter below never sees.
  if (
    !(await take(env.DB, `guest-otp:ip:${ip}`, LIMITS.guestOtpRequestPerIp)) ||
    (await countPhoneOtpSendsForUserSince(env.DB, ipKey, dayAgo)) >= MAX_GUEST_OTP_SENDS_PER_IP_PER_DAY
  ) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  if (await findActiveGuestWatchForPhone(env.DB, phone, carrier, trackingNumber)) {
    return NextResponse.json({ error: "already_watching" }, { status: 409 });
  }
  if ((await countGuestWatchesForPhoneSince(env.DB, phone, now - 86400)) >= MAX_GUEST_WATCHES_PER_PHONE_PER_DAY) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  const existing = await findGuestPhoneOtp(env.DB, phone, carrier, trackingNumber);
  if (existing && now - existing.created_at < PHONE_OTP_RESEND_COOLDOWN_SECONDS) {
    return NextResponse.json(
      { error: "cooldown", retryAfter: PHONE_OTP_RESEND_COOLDOWN_SECONDS - (now - existing.created_at) },
      { status: 429 },
    );
  }
  if (
    (await countPhoneOtpSendsForPhoneSince(env.DB, phone, dayAgo)) >= MAX_PHONE_OTP_SENDS_PER_PHONE_PER_DAY ||
    (await countAllPhoneOtpSendsSince(env.DB, now - 3600, "guest:")) >= MAX_GUEST_OTP_SENDS_PER_HOUR
  ) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  // The counts above are read before this send is recorded; these hold the
  // same caps when several requests arrive at once.
  if (
    !(await takeAll(env.DB, [
      [`wa-otp:guest-ip:${ip}`, LIMITS.whatsappOtpPerGuestIp],
      [`wa-otp:phone:${phone}`, LIMITS.whatsappOtpPerPhone],
    ]))
  ) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const id = crypto.randomUUID();
  const code = generateOtp();
  const expiresAt = now + PHONE_OTP_TTL_SECONDS;
  await insertGuestPhoneOtp(env.DB, {
    id,
    phone,
    carrier,
    tracking_number: trackingNumber,
    label: parsed.data.label?.trim() || null,
    code_hash: await hashOtp(code, env.TOKEN_SECRET),
    expires_at: expiresAt,
  });
  await recordPhoneOtpSend(env.DB, ipKey, phone);
  try {
    await sendOtp(env, phone, code);
  } catch (err) {
    if (err instanceof WhatsAppError) {
      if (err.code === "invalid_recipient") return NextResponse.json({ error: "not_on_whatsapp" }, { status: 400 });
      if (err.code === "rate_limited") return NextResponse.json({ error: "rate_limited" }, { status: 429 });
      if (err.code === "template_unavailable" || err.code === "not_configured") {
        console.error("guest otp send", { error: err.message });
        return NextResponse.json({ error: "not_configured" }, { status: 503 });
      }
    }
    console.error("guest otp send failed", { error: err instanceof Error ? err.message : String(err) });
    return NextResponse.json({ error: "send_failed" }, { status: 502 });
  }
  if (!existing) await count(env.DB, "alert_requested", carrier); // a resend isn't a new request
  return NextResponse.json({ status: "sent", requestId: id, phoneDisplay: formatPhoneForDisplay(phone), expiresAt });
}
