import { db } from "@/lib/db";
import { readUpcoming } from "@/lib/live-upcoming";
import { bearerOk } from "@/lib/purchases";

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return Response.json(await readUpcoming(db()), { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Schedule unavailable" }, { status: 503 });
  }
}
