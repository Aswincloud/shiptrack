import Link from "next/link";
import { COURIER_SHAPES } from "@/carriers/shapes";
import { carrierName } from "@/carriers/names";

// Every courier and what its numbers look like. `likely` holds the ones the
// number being typed could belong to; the rest step back while there are any.
export function CourierList({ likely }: { likely: string[] }) {
  return (
    <section className="wrap couriers" aria-labelledby="couriers-title">
      <h2 id="couriers-title">Couriers it knows</h2>
      <ul>
        {COURIER_SHAPES.map((c) => (
          <li key={c.id} data-match={likely.length === 0 ? undefined : likely.includes(c.id) ? "yes" : "no"}>
            {c.slug ? <Link href={`/couriers/${c.slug}`}>{carrierName(c.id)}</Link> : <b>{carrierName(c.id)}</b>}
            <span>{c.shape}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
