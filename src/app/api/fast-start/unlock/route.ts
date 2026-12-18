import { dbUnlockDeps, cleanEmail, unlock, UNLOCK_PRODUCTS } from "@/lib/fast-start-unlock";
import { bearerOk } from "@/lib/purchases";

export const dynamic = "force-dynamic";

/**
 * POST /api/fast-start/unlock (Bearer FAST_START_UNLOCK_SECRET, called by Larry in bms-dashboard, MAR-34):
 * { email, product: "fast-start", receipt?, asked_by } → { status, link, payment_id, reason? }. Resends a buyer's welcome
 * to `email`, or grants the product free when that address has no purchase. Larry posts the result and a log line.
 */
export async function POST(request: Request) {
  const secret = process.env.FAST_START_UNLOCK_SECRET ?? "";
  if (!secret) return Response.json({ error: "Not configured" }, { status: 503 });
  if (!bearerOk(request.headers.get("authorization"), secret)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const b = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const product = typeof b?.product === "string" && b.product in UNLOCK_PRODUCTS ? b.product : null;
  const email = cleanEmail(b?.email);
  const askedBy = typeof b?.asked_by === "string" && b.asked_by.trim() ? b.asked_by.trim() : null;
  const receipt = typeof b?.receipt === "string" && b.receipt.trim() ? b.receipt.trim() : null;
  if (!product || !email || !askedBy) return Response.json({ error: "Bad request: email, product and asked_by are required" }, { status: 400 });
  try {
    const out = await unlock({ email, product, receipt, asked_by: askedBy }, dbUnlockDeps(process.env));
    console.log("[fast-start] unlock", { status: out.status, payment_id: out.payment_id, asked_by: askedBy });
    return Response.json(out);
  } catch (err) {
    console.error("[fast-start] unlock failed", { error: String(err) });
    return Response.json({ error: "Unlock failed" }, { status: 500 });
  }
}
