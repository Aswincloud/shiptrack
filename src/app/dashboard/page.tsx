import { redirect } from "next/navigation";
import { getEnv } from "@/lib/env";
import { readSessionFromCookies } from "@/lib/auth";
import {
  getUserById,
  listWatchesByUser,
  listAllUsersForAdmin,
  listWatchRequestsForAdmin,
  type WatchRow,
} from "@/lib/db";
import { countsSince } from "@/lib/counts";
import { readLook } from "@/lib/look";
import { ClassicDashboard } from "../classic/ClassicDashboard";
import { DashboardClient } from "./client";
import { ACTIVITY_DAYS } from "./components/activityDays";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const env = getEnv();
  if (!env.DB || !env.TOKEN_SECRET) {
    return <main style={{ padding: 48 }}>Server not configured.</main>;
  }

  const sess = await readSessionFromCookies(env.TOKEN_SECRET);
  if (!sess) redirect("/login");

  const user = await getUserById(env.DB, sess.userId);
  if (!user) redirect("/login");

  const watches = await listWatchesByUser(env.DB, sess.userId);
  const isAdmin = user.is_admin === 1;
  const [adminUsers, adminWatchRequests, adminCounts] = isAdmin
    ? await Promise.all([
        listAllUsersForAdmin(env.DB),
        listWatchRequestsForAdmin(env.DB),
        countsSince(env.DB, Math.floor(Date.now() / 1000), ACTIVITY_DAYS),
      ])
    : [null, null, null];

  const Dashboard = (await readLook()) === "classic" ? ClassicDashboard : DashboardClient;
  return (
    <Dashboard
      email={user.email}
      initialWatches={watches.map(serializeWatch)}
      isAdmin={isAdmin}
      adminUsers={adminUsers}
      adminWatchRequests={adminWatchRequests}
      adminCounts={adminCounts}
    />
  );
}

function serializeWatch(w: WatchRow) {
  return {
    id: w.id,
    email: w.email,
    carrier: w.carrier,
    trackingNumber: w.tracking_number,
    label: w.label,
    status: w.status,
    lastKnownStatus: w.last_known_status,
    lastEventDescription: w.last_event_description ?? null,
    estimatedDelivery: w.estimated_delivery,
    lastPolledAt: w.last_polled_at,
    lastCheckFailed: w.poll_failures > 0,
    createdAt: w.created_at,
    completedAt: w.completed_at,
    pollIntervalSeconds: w.poll_interval_seconds,
  };
}
