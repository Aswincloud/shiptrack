import type { CountEvent, CountRow } from "@/lib/counts";
import { carrierName } from "@/carriers/names";
import { cardStyle } from "@/app/styles";
import { th, td } from "./tableStyles";
import { ACTIVITY_DAYS } from "./activityDays";


// What the site was used for lately, from the daily totals in lib/counts.ts.
export function AdminActivity({ counts }: { counts: CountRow[] }) {
  const total = (event: CountEvent, carrier?: string) =>
    counts.filter((c) => c.event === event && (carrier === undefined || c.carrier === carrier)).reduce((a, c) => a + c.n, 0);

  const tiles: [name: string, n: number, problem?: string, note?: string][] = [
    ["Parcels found", total("lookup_ok")],
    ["Alerts asked for", total("alert_requested")],
    ["Alerts switched on", total("alert_on")],
    ["Alert emails sent", total("email_sent"), total("email_failed") > 0 ? `${total("email_failed")} failed, then retried` : undefined],
    ["WhatsApp alerts sent", total("whatsapp_sent")],
    ["Switched to the old look", total("look_classic"), undefined, `${total("look_new")} switched back`],
  ];
  const carriers = [...new Set(counts.filter((c) => c.carrier !== "site").map((c) => c.carrier))].sort((a, b) => total("lookup_ok", b) - total("lookup_ok", a) || a.localeCompare(b));

  return (
    <div style={{ marginBottom: 32 }}>
      <h2 style={{ fontSize: 16, fontWeight: 600, margin: "0 0 12px" }}>
        Activity, last {ACTIVITY_DAYS} days
      </h2>
      <div style={{ ...cardStyle, display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(130px, 1fr))", gap: 16 }}>
        {tiles.map(([name, n, problem, note]) => (
          <div key={name}>
            <div style={{ fontSize: 24, fontWeight: 700, letterSpacing: "-0.02em" }}>{n.toLocaleString("en-IN")}</div>
            <div style={{ fontSize: 13, color: "var(--muted)" }}>{name}</div>
            {problem && <div style={{ fontSize: 12, color: "var(--danger)" }}>{problem}</div>}
            {note && <div style={{ fontSize: 12, color: "var(--muted)" }}>{note}</div>}
          </div>
        ))}
      </div>
      {carriers.length > 0 && (
        <div style={{ ...cardStyle, padding: 0, marginTop: 12, overflowX: "auto" }}>
          <table className="data-table" style={{ width: "100%", borderCollapse: "collapse", fontSize: 14 }}>
            <thead>
              <tr style={{ color: "var(--muted)", fontSize: 12, textAlign: "left" }}>
                {["Courier", "Found", "Not found", "Errors", "Alerts asked for", "Switched on"].map((h) => (
                  <th key={h} style={th}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {carriers.map((c) => {
                const errors = total("lookup_error", c) + total("poll_error", c);
                return (
                  <tr key={c}>
                    <td style={{ ...td, fontWeight: 600 }} data-label="Courier">{carrierName(c)}</td>
                    <td style={td} data-label="Found">{total("lookup_ok", c)}</td>
                    <td style={td} data-label="Not found">{total("lookup_not_found", c)}</td>
                    <td style={{ ...td, color: errors > 0 ? "var(--danger)" : undefined }} data-label="Errors">{errors}</td>
                    <td style={td} data-label="Alerts asked for">{total("alert_requested", c)}</td>
                    <td style={td} data-label="Switched on">{total("alert_on", c)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p style={{ fontSize: 12, color: "var(--muted)", margin: "8px 4px 0", lineHeight: 1.5 }}>
        &ldquo;Not found&rdquo; runs high: auto-detect asks several couriers about each number, and all but one say no.
        Visits by bots to shared links are included. Errors include the poller&rsquo;s own checks.
      </p>
    </div>
  );
}
