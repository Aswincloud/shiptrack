"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { carrierName } from "@/carriers/names";
import type { CourierDown } from "@/lib/courier-health";
import { shortTime } from "@/lib/journey";

const LOOKUP_DONE = "shiptrack:lookup-done";
/** Call after a lookup made from the page: it may have shown a courier is down, or back. */
export function lookupDone() {
  window.dispatchEvent(new Event(LOOKUP_DONE));
}

const RECHECK_MS = 5 * 60_000;

/**
 * A strip above the header while a courier can't be reached. Nothing otherwise.
 * `initial` comes with the page; the layout stays put while people move around
 * the site, so an open page keeps itself up to date from there.
 */
export function CourierNotice({ initial }: { initial: CourierDown[] }) {
  const [down, setDown] = useState(initial);
  const pathname = usePathname();
  const loadedAt = useRef(pathname);
  const showing = down.length > 0;

  useEffect(() => {
    let gone = false;
    const refresh = async () => {
      if (document.hidden) return;
      const reply = await fetch("/api/carriers/down").then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!gone && Array.isArray(reply?.down)) setDown(reply.down);
    };
    // A page that came with the strip may itself hold that courier's answer.
    if (showing || loadedAt.current !== pathname) void refresh();
    loadedAt.current = pathname;
    const timer = setInterval(refresh, RECHECK_MS);
    window.addEventListener(LOOKUP_DONE, refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener(LOOKUP_DONE, refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [pathname, showing]);

  if (down.length === 0) return null;
  const names = down.map((d) => carrierName(d.carrier));
  const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return (
    <div className="courier-notice" role="status">
      <p className="wrap">
        {/* "We can't reach", not "is down": from here the two look the same. */}
        <strong>We can’t reach {list} right now</strong>
        {names.length === 1 && ` (since ${shortTime(new Date(down[0].since * 1000))})`}. Alerts will carry on once {names.length === 1 ? "it’s" : "they’re"} back.
      </p>
    </div>
  );
}
