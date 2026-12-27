import { db } from "@/lib/db";
import { liveEventsEnabled } from "@/lib/live-events";
import { bearerOk } from "@/lib/purchases";
import { tryZoom, zoomClient } from "@/lib/zoom-registration";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!liveEventsEnabled()) return Response.json({ skipped: "live events are off" });
  const client = zoomClient();
  if (!client) return Response.json({ skipped: "Zoom not configured" });
  const deadline = Date.now() + 45_000;
  const counts = { ready: 0, pending: 0 };
  while (Date.now() < deadline && counts.ready + counts.pending < 50) {
    const result = await tryZoom(db(), client, null, 10_000);
    if (result === "empty") break;
    if (result === "error") return Response.json({ error: "Retry lookup failed" }, { status: 500 });
    counts[result]++;
  }
  return Response.json(counts);
}
