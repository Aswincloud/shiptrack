import { useEffect, useRef } from "react";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard focus for a window opened over the page. Put the returned ref on
 * the element with role="dialog" and give that element tabIndex={-1}.
 *
 * - On open, focus moves into the window: to the element marked
 *   data-first-focus if there is one, else to the window itself, so a screen
 *   reader announces its title. It used to stay on the button behind.
 * - Tab and Shift+Tab stay inside. They used to walk on into the page
 *   underneath, which aria-modal tells assistive tech isn't there.
 * - On close, focus goes back to whatever opened the window, rather than
 *   being dropped at the top of the page.
 */
export function useDialogFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);

  useEffect(() => {
    const box = ref.current;
    if (!box) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (!box.contains(document.activeElement)) {
      (box.querySelector<HTMLElement>("[data-first-focus]") ?? box).focus();
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = Array.from(box.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.getClientRects().length > 0);
      if (items.length === 0) {
        e.preventDefault();
        box.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      // From outside, or from the window itself, a Tab starts at the nearest end.
      const outside = !box.contains(active) || active === box;
      if (e.shiftKey ? outside || active === first : active === last) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (outside) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  return ref;
}
