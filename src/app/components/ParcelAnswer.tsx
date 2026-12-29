import type { TrackingResult } from "@/carriers/types";
import { formatEta, parseCarrierDate } from "@/lib/dates";
import { headline, meaning, routeOf, shortTime } from "@/lib/journey";
import { TimeAgo } from "./TimeAgo";

// The answer to "where's my parcel?", for the coloured band at the top: one
// large line, the courier's own words and time under it, then the route.
export function ParcelAnswer({ result }: { result: TrackingResult }) {
  const answer = headline(result);
  const latest = result.events[result.events.length - 1];
  const at = latest ? parseCarrierDate(latest.timestamp) : null;
  // Quote the courier only when it adds something to the line above.
  const words = latest?.description.trim() ?? "";
  const quote = words && !answer.toLowerCase().includes(words.toLowerCase().replace(/^shipment /, "")) ? words : null;
  const over = result.status === "delivered" || result.status === "returned";
  const eta = over ? "" : formatEta(result.estimatedDelivery);
  const route = routeOf(result);
  const plain = meaning(latest);

  return (
    <div className="wrap answer">
      <div aria-live="polite">
        <h1>{answer}</h1>
        {(at || quote || plain || eta) && (
          <p>
            {at && (
              <>
                Last scan {shortTime(at)}
                <TimeAgo date={at} prefix=" (" suffix=")" />
                {quote ? <>: “{quote}”.</> : "."}
              </>
            )}
            {!at && quote && <>The courier says “{quote}”.</>}
            {plain && <> {plain}</>}
            {eta && <> Expected by {eta}.</>}
          </p>
        )}
      </div>
      {route.length > 0 && (
        <ol className="route" aria-label="Route">
          {route.map((n, i) => (
            <li
              key={i}
              data-state={n.state}
              data-left={n.left ? "" : undefined}
              data-folded={n.folded ? "" : undefined}
              aria-current={n.state === "here" ? "step" : undefined}
            >
              {n.state === "here" && <span className="box" aria-hidden />}
              {n.name}
              {n.at && !n.folded && <RouteTime at={n.at} />}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function RouteTime({ at }: { at: Date }) {
  const [day, clock] = shortTime(at).split(/, (?=\d+:)/);
  return (
    <small>
      {day}
      {clock && <span className="clock">, {clock}</span>}
    </small>
  );
}
