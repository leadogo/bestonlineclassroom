import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { db } from "./db.ts";

const MAX_BODY_BYTES = 64 * 1024;

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function id(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) ? String(value) : text(value);
}

// Verify the exact body before parsing, including Zoom's signed URL challenge.
export async function zoomWebhook(request: Request) {
  if (process.env.zoom_attendance_enabled !== "1") return new Response(null, { status: 404 });
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const secret = process.env.ZOOM_WEBHOOK_SECRET;
  const account = process.env.ZOOM_ACCOUNT_ID;
  if (!secret || !account) return new Response(null, { status: 503 });

  const timestamp = request.headers.get("x-zm-request-timestamp") ?? "";
  const signature = request.headers.get("x-zm-signature") ?? "";
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
      !/^v0=[a-f0-9]{64}$/.test(signature)) return new Response(null, { status: 401 });
  const body = Buffer.from(await request.arrayBuffer());
  if (body.length > MAX_BODY_BYTES) return new Response(null, { status: 413 });
  const expected = createHmac("sha256", secret).update("v0:" + timestamp + ":").update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(3), "hex"))) return new Response(null, { status: 401 });

  let message;
  try { message = JSON.parse(body.toString()); } catch { return new Response(null, { status: 400 }); }
  const { event, event_ts, payload } = message ?? {};
  if (event === "endpoint.url_validation") {
    const plainToken = payload?.plainToken;
    if (!plainToken || typeof plainToken !== "string") return new Response(null, { status: 400 });
    const encryptedToken = createHmac("sha256", secret).update(plainToken).digest("hex");
    return Response.json({ plainToken, encryptedToken });
  }
  if (event !== "webinar.participant_joined" && event !== "webinar.participant_left")
    return new Response(null, { status: 204 });
  if (payload?.account_id !== account) return new Response(null, { status: 403 });

  const webinar = payload.object;
  const participant = webinar?.participant;
  const kind = event === "webinar.participant_joined" ? "join" : "leave";
  const when = text(kind === "join" ? participant?.join_time : participant?.leave_time);
  const connection = text(participant?.participant_uuid) || id(participant?.user_id);
  const occurrence = id(webinar?.occurrence_id);
  if (!/^\d+$/.test(id(webinar?.id)) || !text(webinar.uuid) || !connection ||
      (webinar.occurrence_id != null && !occurrence) || !Number.isSafeInteger(event_ts) || event_ts <= 0 ||
      !/(Z|[+-]\d\d:\d\d)$/.test(when) || !Number.isFinite(Date.parse(when)))
    return new Response(null, { status: 400 });

  // Connection IDs are scoped to a webinar instance. Never store the raw payload.
  const key = createHash("sha256").update(JSON.stringify([webinar.uuid, connection])).digest("hex");
  try {
    const { data: windows, error } = await db().rpc("record_live_attendance", {
      p_webinar: id(webinar.id), p_occurrence: occurrence || null,
      p_key: key, p_kind: kind, p_when: when, p_event_ts: event_ts,
      p_zoom_id: text(participant.registrant_id) || null, p_email: text(participant.email).toLowerCase() || null,
    });
    if (!error && Number.isInteger(windows)) {
      if (windows !== 1) console.warn("[zoom-attendance] skipped event", { matchingWindows: windows });
      return new Response(null, { status: 204 });
    }
  } catch { /* Retry below without logging participant data. */ }
  console.error("[zoom-attendance] write failed");
  return new Response(null, { status: 503 });
}
