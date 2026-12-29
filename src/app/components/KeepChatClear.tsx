"use client";

import { useEffect, useRef, type ReactNode } from "react";

// How much of the bottom of the screen the chat button takes up, with a little
// room above it.
const STRIP_PX = 100;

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
    let io: IntersectionObserver | undefined;
    // In pixels, redone on resize: a percentage here would be of the width.
    const watch = () => {
      io?.disconnect();
      const above = Math.max(0, window.innerHeight - STRIP_PX);
      io = new IntersectionObserver((entries) => away(entries[entries.length - 1].isIntersecting), {
        rootMargin: `-${above}px 0px 0px 0px`,
      });
      io.observe(el);
    };
    watch();
    window.addEventListener("resize", watch);
    return () => {
      window.removeEventListener("resize", watch);
      io?.disconnect();
      away(false);
    };
  }, []);
  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
