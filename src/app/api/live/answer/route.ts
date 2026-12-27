import { db } from "@/lib/db";
import { liveEventsEnabled, liveOff, saveAnswer } from "@/lib/live-events";
import { bearerOk } from "@/lib/purchases";
import { TOKEN_RE } from "@/lib/registrants";

const answers = new Set(["buyers", "listings", "follow_up", "learn_ai"]);

export async function POST(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!liveEventsEnabled()) return liveOff();
  const body = await request.json().catch(() => null);
  if (!answers.has(body?.want)) return Response.json({ error: "Invalid answer" }, { status: 422 });
  try {
    if (typeof body.token !== "string" || !TOKEN_RE.test(body.token) || !await saveAnswer(db(), body.token, body.want)) {
      return Response.json({ error: "Not found" }, { status: 404 });
    }
    return new Response(null, { status: 204 });
  } catch {
    return Response.json({ error: "Answer update failed" }, { status: 500 });
  }
}
