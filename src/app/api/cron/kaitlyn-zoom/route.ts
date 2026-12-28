import { bearerOk } from "@/lib/purchases";
import { runZoomBots } from "@/lib/zoom-bots";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) return new Response(null, { status: 401 });
  return Response.json({ checked: await runZoomBots() });
}
