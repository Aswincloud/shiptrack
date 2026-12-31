/**
 * Whether a dropdown's list is open. Escape then closes the list, and a window
 * listening for Escape as well should leave that one alone.
 */
export function dropdownOpen(): boolean {
  try {
    return document.querySelector("select:open") !== null;
  } catch {
    return false; // no :open here, and the browser's own list keeps its Escape
  }
}
