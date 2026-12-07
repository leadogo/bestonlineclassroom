import { db } from "@/lib/db";
import { getEvent } from "@/lib/events";
import { scheduleOf, sessionFor } from "@/lib/daily-schedule";
import { fastStartItems, recordingAvailableAt, verifyAccessToken } from "@/lib/fast-start";
import { bearerOk } from "@/lib/purchases";

export const dynamic = "force-dynamic";

/**
 * POST /api/fast-start/access (Bearer REGISTER_SECRET, called by the site's /fast-start page): a buyer's token → what
 * their page shows. The signature is checked here (FAST_START_SECRET never leaves the classroom) and the purchase row is
 * read every time, so a refund ends access at once. The workshop recording is the event's hosted video, shown from
 * three hours after the buyer's own session ends.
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

  const reg = p.data.registrant_id ? await db().from("registrants").select("first_name, session_date, event_id").eq("id", p.data.registrant_id).maybeSingle() : null;
  if (reg?.error) return Response.json({ error: "Lookup failed" }, { status: 500 });
  const ev = reg?.data ? await db().from("events").select("slug").eq("id", reg.data.event_id).maybeSingle() : null;
  const event = ev?.data ? await getEvent(ev.data.slug).catch(() => null) : null;
  const session = event && reg?.data ? sessionFor(scheduleOf(event), reg.data.session_date) : null;
  const availableAt = session ? recordingAvailableAt(session.end) : null;
  const ready = Boolean(availableAt && availableAt.getTime() <= Date.now() && event?.video_url);
  return Response.json({
    status: "active",
    first_name: reg?.data?.first_name ?? null,
    items: fastStartItems(process.env),
    recording: { available_at: availableAt?.toISOString() ?? null, url: ready ? event!.video_url : null },
  });
}
