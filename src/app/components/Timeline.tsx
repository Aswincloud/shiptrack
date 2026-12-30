import type { TrackingEvent } from "@/carriers/types";
import { parseCarrierDate } from "@/lib/dates";
import { sentTo, shortTime, stopsOf } from "@/lib/journey";

// Every scan, newest first, grouped by the place it happened. Shared by the
// result page, the shared tracking page and the dashboard's history window.
export function Timeline({ events }: { events: TrackingEvent[] }) {
  if (events.length === 0) {
    return <p style={{ color: "var(--muted)", margin: 0 }}>No scans yet.</p>;
  }
  // Callers pass events oldest first; people want the newest at the top.
  const stops = stopsOf(events).reverse();
  return (
    <ol className="stops">
      {stops.map((stop, i) => (
        <li key={i}>
          {stop.place && <h3>{stop.place}</h3>}
          {stop.scans
            .slice()
            .reverse()
            .map((ev, j) => {
              const at = parseCarrierDate(ev.timestamp);
              // The heading above only says where it was; some couriers also
              // say where that scan sent it.
              const to = sentTo(ev);
              return (
                <div className="scan" key={j}>
                  {at ? <time dateTime={at.toISOString()}>{shortTime(at)}</time> : <span className="when">{ev.timestamp}</span>}
                  <div>
                    {ev.description}
                    {to && <div className="to">To {to}</div>}
                  </div>
                </div>
              );
            })}
        </li>
      ))}
    </ol>
  );
}
