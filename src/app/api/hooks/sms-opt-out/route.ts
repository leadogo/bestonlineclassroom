import { after } from "next/server";
import { db, pageAll } from "@/lib/db";
import { authorize, last4, parseReport } from "@/lib/sms-opt-out";
import { pushOptOutToRoezan, recordOptOut, tagOptOutInAc } from "@/lib/sms-opt-out-store";

export const dynamic = "force-dynamic";

/** Katherine's secret is this app's REGISTER_SECRET (her CLASSROOM_API_SECRET); Zapier's is SMS_OPTOUT_WEBHOOK_SECRET. */
const caller = (request: Request) => authorize(request.headers.get("authorization"), request.headers.get("x-optout-secret"), process.env.REGISTER_SECRET ?? "", process.env.SMS_OPTOUT_WEBHOOK_SECRET ?? "");

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const type = request.headers.get("content-type") ?? "";
  try {
    if (type.includes("application/x-www-form-urlencoded") || type.includes("multipart/form-data")) return Object.fromEntries((await request.formData()).entries());
    const j = await request.json();
    return j && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * POST /api/hooks/sms-opt-out (Roezan 8b, MAR-28): a STOP or soft opt-out from either texting number.
 * Body (JSON or form): { phone, source: roezan|ghl|katherine|manual|soft, keyword?, message?, event?, at? }; event=opted_out
 * is Roezan's Zapier "Contact Opted Out" trigger (no reply text). Katherine/GHL/manual opt-outs are pushed on to Roezan
 * through a Zap (SMS_OPTOUT_ROEZAN_PUSH_ENABLED, OFF).
 * 200 { ok, created, reason } on a write, 200 { ignored: true } for an ordinary reply, 422 for a bad phone or source.
 * Never echoes the message back; logs only the last four digits.
 */
export async function POST(request: Request) {
  const who = caller(request);
  if (who === 401) return Response.json({ error: "Unauthorized" }, { status: 401 });
  if (who === 503) return Response.json({ error: "Not configured" }, { status: 503 });
  const body = await readBody(request);
  if (!body) return Response.json({ error: "Bad body" }, { status: 400 });
  const report = parseReport(body, who === "katherine");
  if ("error" in report) return Response.json({ error: report.error }, { status: 422 });
  if ("ignored" in report) return Response.json({ ignored: true });
  try {
    const { created, row } = await recordOptOut(report);
    console.log("[sms-opt-out]", who, report.source, row.reason, last4(report.phone), created ? "new" : "repeat");
    if (!row.ac_tagged_at) after(() => tagOptOutInAc(report.phone));
    if (!row.roezan_pushed_at && row.source !== "roezan") after(() => pushOptOutToRoezan(row));
    return Response.json({ ok: true, created, reason: row.reason });
  } catch (e) {
    console.error("[sms-opt-out] write failed", last4(report.phone), e instanceof Error ? e.message : e);
    return Response.json({ error: "Write failed" }, { status: 500 });
  }
}

/** GET /api/hooks/sms-opt-out?since=<ISO> (Bearer only): the list now, cleared rows left out, changed since `since` (less a minute) when given. A manual clear does not show up here: the phone stays blocked on the caller's side until a full read. */
export async function GET(request: Request) {
  if (caller(request) !== "katherine") return Response.json({ error: "Unauthorized" }, { status: 401 });
  const since = new URL(request.url).searchParams.get("since");
  if (since && !Number.isFinite(Date.parse(since))) return Response.json({ error: "Bad since" }, { status: 400 });
  try {
    const rows = await pageAll<{ phone_e164: string; source: string; reason: string | null; last_seen_at: string }>((from, to) => {
      let q = db().from("sms_opt_outs").select("phone_e164, source, reason, last_seen_at").is("cleared_at", null);
      // The cursor overlaps by a minute: last_seen_at is stamped just before its write commits, so a strict cursor could skip a row. Repeats are harmless (keyed by phone).
      if (since) q = q.gte("last_seen_at", new Date(Date.parse(since) - 60_000).toISOString());
      return q.order("last_seen_at").order("phone_e164").range(from, to);
    });
    return Response.json({ optOuts: rows.map((r) => ({ phone: r.phone_e164, source: r.source, reason: r.reason, at: r.last_seen_at })) }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "Read failed" }, { status: 500 });
  }
}
