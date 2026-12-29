"use client";

import { useEffect, useRef, type ReactNode } from "react";

// How much of the bottom of the screen the chat button takes up.
const STRIP = "-86% 0px 0px 0px";

/**
 * Wraps a form the chat button must not sit on. On a phone that button floats
 * over the text column, and it covered "Turn on alerts" and the sign-in link.
 * It steps aside while the form is at the bottom of the screen, where it
 * floats, and comes back when the form has scrolled past. The hiding itself is
 * in globals.css, for phones only.
 */
export function KeepChatClear({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const away = (on: boolean) => document.body.toggleAttribute("data-chat-away", on);
    const io = new IntersectionObserver((entries) => away(entries[entries.length - 1].isIntersecting), { rootMargin: STRIP });
    io.observe(el);
    return () => {
      io.disconnect();
      away(false);
    };
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
