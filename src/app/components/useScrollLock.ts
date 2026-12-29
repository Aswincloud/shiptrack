import { useEffect } from "react";

/**
 * Keep the page still while a window is open over it. Scrolling past the end of
 * the window's own list used to scroll the page behind, redrawing the whole
 * screen (seen as flicker). The scrollbar's width is kept as padding, so the
 * page doesn't step sideways when the bar goes.
 */
export function useScrollLock() {
  useEffect(() => {
    const root = document.documentElement;
    const { body } = document;
    const before = { overflow: root.style.overflow, padding: body.style.paddingRight };
    const bar = window.innerWidth - root.clientWidth;
    root.style.overflow = "hidden";
    if (bar > 0) body.style.paddingRight = `${bar}px`;
    return () => {
      root.style.overflow = before.overflow;
      body.style.paddingRight = before.padding;
    };
  }, []);
}
