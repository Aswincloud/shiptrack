import type { Look } from "@/lib/look";

/** Button to change between the new and the old look (see lib/look.ts). */
export function LookSwitch({ look }: { look: Look }) {
  return (
    <form action="/api/look" method="post" className="look-switch">
      <input type="hidden" name="look" value={look === "classic" ? "new" : "classic"} />
      <button type="submit">{look === "classic" ? "Try the new look" : "Use the old look"}</button>
    </form>
  );
}
