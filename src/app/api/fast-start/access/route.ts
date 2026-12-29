import { db } from "@/lib/db";
import { fastStartItems, recordingState, verifyAccessToken } from "@/lib/fast-start";
import { buyerSession } from "@/lib/fast-start-send";
import { bearerOk } from "@/lib/purchases";

export const dynamic = "force-dynamic";

/**
 * POST /api/fast-start/access (Bearer REGISTER_SECRET, called by the site's /fast-start page): a buyer's token → what
 * their page shows. The signature is checked here (FAST_START_SECRET never leaves the classroom) and the purchase row is
 * read every time, so a refund ends access at once. The workshop recording unlocks three hours after the buyer's own
 * session ends. Live sessions each have a separate upload.
 */
export async function POST(request: Request) {
  const secret = process.env.FAST_START_SECRET ?? "";
  if (!bearerOk(request.headers.get("authorization"), process.env.REGISTER_SECRET ?? "")) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (!secret) return Response.json({ error: "Not configured" }, { status: 503 });
  const body = (await request.json().catch(() => null)) as { t?: unknown } | null;
  const paymentId = verifyAccessToken(body?.t, secret);
  if (!paymentId) return Response.json({ status: "invalid" });

  const p = await db().from("purchases").select("status, refunded_at, registrant_id").eq("payment_id", paymentId).maybeSingle();
  if (p.error) return Response.json({ error: "Lookup failed" }, { status: 500 });
  if (!p.data) return Response.json({ status: "invalid" });
  if (p.data.status !== "succeeded" || p.data.refunded_at) return Response.json({ status: "refunded" });

  const b = await buyerSession(p.data.registrant_id).catch(() => undefined);
  if (b === undefined) return Response.json({ error: "Lookup failed" }, { status: 500 });
  const ready = b ? recordingState(b.availableAt, b.videoUrl, new Date()) === "due" : false;
  return Response.json({
    status: "active",
    event: b?.event ?? null,
    first_name: b?.firstName ?? null,
    items: fastStartItems(process.env),
    recording: { available_at: b?.availableAt?.toISOString() ?? null, url: ready ? b!.videoUrl : null },
  });
}
