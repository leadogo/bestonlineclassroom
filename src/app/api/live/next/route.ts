import { db } from "@/lib/db";
import { liveEventsEnabled, liveOff, liveSession, signupEvent } from "@/lib/live-events";
import { bearerOk } from "@/lib/purchases";

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!liveEventsEnabled()) return liveOff();
  const event = signupEvent(new URL(request.url).searchParams.get("event"));
  if (!event) return Response.json({ error: "Not found" }, { status: 404 });
  try {
    const session = await liveSession(db(), { event, by: "start" });
    if (!session) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(session.details, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Session lookup failed" }, { status: 500 });
  }
}
