import { db } from "@/lib/db";
import { bearerOk } from "@/lib/purchases";
import { vipHosts } from "@/lib/vip-host";
import { vipQueue } from "@/lib/challenge-vip";

export const maxDuration = 60;

export async function GET(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.CRON_SECRET ?? "")) return new Response(null, { status: 401 });
  const [result, hosts] = await Promise.all([vipQueue(db()), vipHosts(db())]);
  result.failed += hosts.failed;
  return Response.json(result, { status: result.failed ? 503 : 200 });
}
