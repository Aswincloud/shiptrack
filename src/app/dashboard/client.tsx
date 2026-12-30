"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { buttonGhostStyle, buttonStyle, cardStyle } from "../styles";
import type { ClientWatch, AdminUser, AdminWatchRequest } from "./components/types";
import { AddWatchModal } from "./components/AddWatchModal";
import { HistoryModal } from "./components/HistoryModal";
import { WatchTable } from "./components/WatchTable";
import { AdminSection } from "./components/AdminSection";
import { AdminWatchRequests } from "./components/AdminWatchRequests";
import { AdminActivity } from "./components/AdminActivity";
import type { CountRow } from "@/lib/counts";

export function DashboardClient({
  email,
  initialWatches,
  isAdmin,
  adminUsers,
  adminWatchRequests,
  adminCounts,
}: {
  email: string;
  initialWatches: ClientWatch[];
  isAdmin: boolean;
  adminUsers: AdminUser[] | null;
  adminWatchRequests: AdminWatchRequest[] | null;
  adminCounts: CountRow[] | null;
}) {
  const router = useRouter();
  const [watches, setWatches] = useState<ClientWatch[]>(initialWatches);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [viewing, setViewing] = useState<ClientWatch | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [showAdd, setShowAdd] = useState(false);

  // Active (pending/active) shipments stay in the main list; finished ones
  // (completed/cancelled) drop into the collapsed "Delivered" section.
  const activeWatches = watches.filter((w) => w.status === "pending" || w.status === "active");
  const doneWatches = watches.filter((w) => w.status === "completed" || w.status === "cancelled");

  async function cancelWatch(id: string) {
    if (!confirm("Stop alerts for this shipment?")) return;
    const res = await fetch(`/api/watches/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => null);
    if (res?.ok) {
      setWatches((ws) => ws.map((w) => (w.id === id ? { ...w, status: "cancelled" } : w)));
    } else {
      // Otherwise the row just stayed put and the alerts kept coming.
      alert("Couldn't stop alerts for this shipment. Please try again.");
    }
  }

  return (
    <main style={{ maxWidth: 960, margin: "0 auto", padding: "48px 24px" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "end", gap: 16, flexWrap: "wrap", marginBottom: 28 }}>
        <div>
          <h1 style={{ fontSize: 38, fontWeight: 750, fontStretch: "108%", lineHeight: 1.1, margin: 0 }}>My parcels</h1>
          <p style={{ color: "var(--muted)", margin: "4px 0 0" }}>Signed in as {email}</p>
        </div>
        <button type="button" onClick={() => setShowAdd(true)} style={buttonStyle}>
          Add a parcel
        </button>
      </header>

      <section style={{ marginBottom: 32 }}>
        {watches.length === 0 ? (
          <div style={cardStyle}>
            <strong style={{ fontSize: 19 }}>No parcels yet</strong>
            <p style={{ color: "var(--muted)", margin: "4px 0 0" }}>
              Add one here, or <Link href="/">look one up</Link> and turn on alerts. We’ll email you each time it moves.
            </p>
          </div>
        ) : activeWatches.length === 0 ? (
          <div style={cardStyle}>
            <strong style={{ fontSize: 19 }}>Nothing on the way</strong>
            <p style={{ color: "var(--muted)", margin: "4px 0 0" }}>Your finished parcels are below. Delivered ones stay for a year.</p>
          </div>
        ) : (
          <WatchTable
            watches={activeWatches}
            editingId={editingId}
            setEditingId={setEditingId}
            setWatches={setWatches}
            cancelWatch={cancelWatch}
            setViewing={setViewing}
          />
        )}
      </section>

      {doneWatches.length > 0 && (
        <section style={{ marginBottom: 32 }}>
          <button
            type="button"
            onClick={() => setShowDone((s) => !s)}
            style={{
              ...sectionTitle,
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              background: "none",
              border: "none",
              cursor: "pointer",
              padding: 0,
            }}
            aria-expanded={showDone}
          >
            <span style={{ transition: "transform 0.15s", transform: showDone ? "rotate(90deg)" : "none" }}>▸</span>
            Finished ({doneWatches.length})
          </button>
          {showDone && (
            <div style={{ marginTop: 12 }}>
              <WatchTable
                watches={doneWatches}
                editingId={editingId}
                setEditingId={setEditingId}
                setWatches={setWatches}
                cancelWatch={cancelWatch}
                setViewing={setViewing}
              />
            </div>
          )}
        </section>
      )}

      {isAdmin && (
        <section>
          {adminCounts && <AdminActivity counts={adminCounts} />}
          {adminWatchRequests && <AdminWatchRequests initialRequests={adminWatchRequests} />}
          {adminUsers && <AdminSection initialUsers={adminUsers} currentUserId={undefined} />}
        </section>
      )}

      <div style={{ marginTop: 40, textAlign: "center" }}>
        <button
          type="button"
          style={{ ...buttonGhostStyle, padding: "8px 16px", fontSize: 13 }}
          onClick={async () => {
            await fetch("/api/auth/logout", { method: "POST" });
            router.push("/");
            // Re-render the header for the new signed-out state (see login).
            router.refresh();
          }}
        >
          Sign out
        </button>
      </div>

      {viewing && <HistoryModal watch={viewing} onClose={() => setViewing(null)} />}
      {showAdd && (
        <AddWatchModal
          defaultEmail={email}
          onClose={() => setShowAdd(false)}
          onAdded={(w) => {
            setWatches((ws) => [w, ...ws]);
            setShowAdd(false);
          }}
        />
      )}
    </main>
  );
}

const sectionTitle: React.CSSProperties = {
  fontSize: 20,
  fontWeight: 700,
  color: "var(--fg)",
  margin: "0 0 12px",
};
