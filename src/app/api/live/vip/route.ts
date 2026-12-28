import { db } from "@/lib/db";
import { bearerOk } from "@/lib/purchases";
import { vipRequest } from "@/lib/challenge-vip";
import { privateHeaders } from "@/lib/live-links";

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return new Response(null, { status: 401 });
  try {
    const result = await vipRequest(db(), await request.json());
    return Response.json(result, { headers: privateHeaders, status: result.ok ? 200 : 400 });
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: privateHeaders });
  }
}
