"use client";

import { useSyncExternalStore } from "react";
import { carrierName } from "@/carriers/names";
import { forgetAllParcels, forgetParcel, noRecentParcels, onRecentChange, recentParcels, withoutRecent, type RecentParcel } from "@/lib/recent";
import { TimeAgo } from "./TimeAgo";

/** Parcels looked up in this browser before. Nothing at all until there is one. */
export function RecentParcels({ current, onPick }: { current?: Pick<RecentParcel, "carrier" | "tracking">; onPick: (p: RecentParcel) => void }) {
  const all = useSyncExternalStore(onRecentChange, recentParcels, noRecentParcels);
  const list = current ? withoutRecent(all, current) : all;
  if (list.length === 0) return null;
  return (
    <section className="wrap recent" aria-labelledby="recent-title">
      <header>
        <h2 id="recent-title">You looked up</h2>
        <button type="button" onClick={forgetAllParcels}>Clear the list</button>
      </header>
      <ul>
        {list.map((p) => (
          <li key={`${p.carrier} ${p.tracking}`}>
            <button type="button" className="pick" onClick={() => onPick(p)}>
              <b>{p.answer}</b>
              <span>
                {carrierName(p.carrier)} {p.tracking}
                {/* The answer is as old as this. Picking it asks again. */}
                <TimeAgo date={new Date(p.at)} prefix=", " />
              </span>
            </button>
            <button type="button" onClick={() => forgetParcel(p)} aria-label={`Remove ${p.tracking} from the list`} title="Remove">×</button>
          </li>
        ))}
      </ul>
      <p>Only this browser keeps this list.</p>
    </section>
  );
}
