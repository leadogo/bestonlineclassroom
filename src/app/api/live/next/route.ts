import { db } from "@/lib/db";
import { KAI_LIVE, liveSession, signupEvent } from "@/lib/live-events";
import { bearerOk } from "@/lib/purchases";

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const params = new URL(request.url).searchParams;
  const event = signupEvent(params.get("event"));
  if (!event) return Response.json({ error: "Not found" }, { status: 404 });
  // Signup rolls at start. Checkout still needs that same occurrence until midnight ET.
  const date = event === KAI_LIVE ? params.get("date") ?? undefined : undefined;
  if (date !== undefined && !/^\d{4}-\d\d-\d\d$/.test(date)) {
    return Response.json({ error: "Invalid checkout date" }, { status: 400 });
  }
  try {
    const session = await liveSession(db(), { event, date, by: "start" });
    if (!session) return Response.json({ error: "Not found" }, { status: 404 });
    return Response.json(session.details, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Session lookup failed" }, { status: 500 });
  }
}
