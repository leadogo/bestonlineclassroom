import { db } from "../../../../lib/db.ts";
import { bearerOk } from "../../../../lib/purchases.ts";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) {
    return new Response(null, { status: 401, headers });
  }
  try {
    const { data, error } = await db().from("katherine_settings").select("target")
      .eq("key", "katherine_buy_target").maybeSingle();
    if (error) throw error;
    return Response.json({ target: data?.target ?? null }, { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
