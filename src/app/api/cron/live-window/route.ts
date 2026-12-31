import { syncLiveWindow } from "../../../../lib/live-window.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

export const maxDuration = 300;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (request.method !== "GET") return new Response(null, { status: 405 });
  const query = new URL(request.url).searchParams;
  if ([...query].some(([key, value]) => key !== "dry" || value !== "1")) {
    return Response.json({ error: "Unsupported parameter" }, { status: 400 });
  }
  try {
    const result = await syncLiveWindow({ dry: query.has("dry") });
    return Response.json(result, { status: result.failed ? 503 : 200 });
  } catch {
    return Response.json({ error: "Live window sync unavailable" }, { status: 503 });
  }
}
