import { db } from "@/lib/db";
import { AILG_LIVE, liveEventsEnabled, liveOff, liveSession } from "@/lib/live-events";
import { bearerOk } from "@/lib/purchases";

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!liveEventsEnabled()) return liveOff();
  if (new URL(request.url).searchParams.get("event") !== AILG_LIVE) return Response.json({ error: "Not found" }, { status: 404 });
  try {
    const session = await liveSession(db(), { by: "start" });
    if (!session) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(session.details, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Session lookup failed" }, { status: 500 });
  }
}
