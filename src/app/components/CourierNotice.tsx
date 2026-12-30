import { carrierName } from "@/carriers/names";
import type { CourierDown } from "@/lib/courier-health";
import { shortTime } from "@/lib/journey";

/** A strip above the header while a courier can't be reached. Nothing otherwise. */
export function CourierNotice({ down }: { down: CourierDown[] }) {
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
