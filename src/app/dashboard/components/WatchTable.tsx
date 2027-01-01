"use client";

import { useState } from "react";
import Link from "next/link";
import { inputStyle, buttonStyle, buttonGhostStyle, intervalLabel } from "../../styles";
import { IntervalPicker } from "../../components/IntervalPicker";
import type { ClientWatch } from "./types";
import { TimeAgo } from "../../components/TimeAgo";
import { formatCarrierDate, formatEta } from "@/lib/dates";
import { keptUntil } from "@/lib/retention";
import { displayStatus } from "@/lib/status";
import { toneOf } from "@/lib/journey";
import { carrierName } from "@/carriers/names";

// Shared list used for both the active parcels and the collapsed "Delivered"
// section, so the two render identically.
export function WatchTable({
  watches,
  editingId,
  setEditingId,
  setWatches,
  cancelWatch,
  setViewing,
}: {
  watches: ClientWatch[];
  editingId: string | null;
  setEditingId: (id: string | null) => void;
  setWatches: React.Dispatch<React.SetStateAction<ClientWatch[]>>;
  cancelWatch: (id: string) => void;
  setViewing: (w: ClientWatch | null) => void;
}) {
  return (
    <ul className="parcels">
      {watches.map((w) => (
        <WatchRow
          key={w.id}
          watch={w}
          editing={editingId === w.id}
          onEdit={() => setEditingId(w.id)}
          onSave={(patch) => {
            setWatches((ws) => ws.map((x) => (x.id === w.id ? { ...x, ...patch } : x)));
            setEditingId(null);
          }}
          onCancel={() => cancelWatch(w.id)}
          onCloseEdit={() => setEditingId(null)}
          onView={() => setViewing(w)}
        />
      ))}
    </ul>
  );
}

function WatchRow({
  watch: w,
  editing,
  onEdit,
  onSave,
  onCancel,
  onCloseEdit,
  onView,
}: {
  watch: ClientWatch;
  editing: boolean;
  onEdit: () => void;
  onSave: (patch: Partial<ClientWatch>) => void;
  onCancel: () => void;
  onCloseEdit: () => void;
  onView: () => void;
}) {
  const [label, setLabel] = useState(w.label ?? "");
  const [email, setEmail] = useState(w.email);
  const [intervalSeconds, setIntervalSeconds] = useState<number>(w.pollIntervalSeconds);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  async function save() {
    const body: Record<string, unknown> = {};
    if (label !== (w.label ?? "")) body.label = label || null;
    if (email !== w.email) body.email = email;
    if (intervalSeconds !== w.pollIntervalSeconds) body.pollIntervalSeconds = intervalSeconds;
    // Nothing changed: the API has nothing to update and would answer "not found".
    if (Object.keys(body).length === 0) {
      onCloseEdit();
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch(`/api/watches/${encodeURIComponent(w.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const reply = (await res.json().catch(() => ({}))) as { pendingConfirmation?: boolean; error?: string; message?: string };
      if (!res.ok) {
        // A refused save used to leave the row sitting in edit mode with no
        // word of why, and a dropped connection left the button on "…" for good.
        setSaveError(
          reply.error === "invalid_input"
            ? "Check the email address and try again."
            : reply.error === "send_failed"
              ? "Saved, but the confirmation email to that address couldn't be sent. Save again to retry."
              : reply.error === "rate_limited" && reply.message
                ? reply.message
                : "Couldn't save. Try again.",
        );
        return;
      }
      // Repointing the watch at someone else's address parks it until they
      // confirm — reflect that instead of leaving the row looking active.
      onSave({
        label: label || null,
        email,
        pollIntervalSeconds: intervalSeconds,
        ...(reply.pendingConfirmation ? { status: "pending" } : {}),
      });
    } catch {
      setSaveError("Network error. Try again.");
    } finally {
      setSaving(false);
    }
  }

  // For both 'cancelled' (user) and 'completed' (poller saw delivered/returned)
  // we want to show the *outcome* — but cancelled by the user has no useful
  // last-known status to surface, so we label it explicitly. Completed rows
  // show the real terminal carrier status (e.g. 'delivered').
  const statusText =
    w.status === "cancelled"
      ? "Alerts stopped"
      : // Parked on a notify address that isn't the account's own: no alerts go
        // out until the recipient clicks the confirmation link.
        w.status === "pending"
        ? "Waiting for that address to confirm"
        : w.lastKnownStatus
          ? displayStatus(w.lastKnownStatus, w.lastEventDescription)
          : // Just added and not checked yet, or the courier has no scans for it.
            "No updates from the courier yet";
  const isFinished = w.status === "cancelled" || w.status === "completed";
  const name = w.label ?? w.trackingNumber;
  const courier = carrierName(w.carrier);

  if (editing) {
    return (
      <li className="editing">
        <strong>{name}</strong>
        <div className="fields">
          <label>
            What’s in it
            <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={80} style={inputStyle} />
          </label>
          <label>
            Send alerts to
            <input value={email} onChange={(e) => setEmail(e.target.value)} type="email" style={inputStyle} />
          </label>
          <label>
            Check
            <IntervalPicker value={intervalSeconds} onChange={setIntervalSeconds} style={{ width: "100%", fontSize: 16 }} />
          </label>
        </div>
        <div className="actions">
          <button type="button" onClick={save} disabled={saving} style={{ ...buttonStyle, padding: "8px 16px", fontSize: 15 }}>
            {saving ? "Saving…" : "Save"}
          </button>
          <button type="button" onClick={onCloseEdit} style={small}>Don’t save</button>
        </div>
        {saveError && <div role="alert" style={{ color: "var(--danger)" }}>{saveError}</div>}
      </li>
    );
  }

  const tone = w.status === "cancelled" || w.status === "pending" || !w.lastKnownStatus ? "waiting" : toneOf(w.lastKnownStatus);

  const doneAt = w.status === "completed" ? w.completedAt : null;
  // Not while it waits for someone to confirm: nothing is checked until then.
  const retrying = w.status === "active" && w.lastCheckFailed;

  return (
    <li>
      <span className="tile" data-tone={tone} aria-hidden />
      <div className="what">
        {/* The full answer, with the map, as if looked up on the home page. */}
        <Link className="name" href={`/?${new URLSearchParams({ carrier: w.carrier, tracking: w.trackingNumber })}`}>
          <strong>{name}</strong>
        </Link>
        <div className="status">{statusText}</div>
        <div className="small">
          {courier}
          {w.label ? ` ${w.trackingNumber}` : ""}
          {!isFinished && w.estimatedDelivery ? `, expected by ${formatEta(w.estimatedDelivery)}` : ""}
        </div>
        <div className="small">
          {isFinished
            ? doneAt !== null && `Finished ${formatCarrierDate(new Date(doneAt * 1000), false)}, kept until ${formatCarrierDate(keptUntil(doneAt), false)}`
            : `Alerts to ${w.email}, checked ${intervalLabel(w.pollIntervalSeconds).toLowerCase()}`}
          {!isFinished && w.lastPolledAt && (
            <TimeAgo
              date={new Date(w.lastPolledAt * 1000)}
              prefix={retrying ? " (last try, " : " (last "}
              suffix={retrying ? ", got nothing; we’ll keep trying)" : ")"}
            />
          )}
        </div>
      </div>
      <div className="actions">
        <button type="button" onClick={onView} style={small} aria-label={`See the journey of ${name}`}>Journey</button>
        {!isFinished && (
          <>
            <button type="button" onClick={onEdit} style={small} aria-label={`Edit ${name}`}>Edit</button>
            <button type="button" onClick={onCancel} style={{ ...small, color: "var(--danger)" }} aria-label={`Stop alerts for ${name}`}>Stop alerts</button>
          </>
        )}
      </div>
    </li>
  );
}

const small: React.CSSProperties = { ...buttonGhostStyle, padding: "7px 13px", fontSize: 15 };
