import { syncClientTags } from "../../../../lib/client-tags.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

export const maxDuration = 800;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const query = new URL(request.url).searchParams;
  if (request.method === "HEAD") return new Response(null, { status: 405 });
  if ([...query.keys()].some(key => key !== "now" && key !== "dry")) {
    return Response.json({ error: "Unsupported parameter" }, { status: 400 });
  }
  if (request.method === "POST" && query.get("now") !== "1") {
    return Response.json({ error: "Expected now=1" }, { status: 400 });
  }
  if (query.has("dry") && query.get("dry") !== "1") {
    return Response.json({ error: "Expected dry=1" }, { status: 400 });
  }
  const result = await syncClientTags(process.env, fetch, query.has("dry"));
  return Response.json(result, { status: result.ok ? 200 : 503 });
}

export const POST = GET;
