import type { SupabaseClient } from "@supabase/supabase-js";
import { liveJoinUrl, liveSession } from "./live-events.ts";
import { emailHash, isTestIdentity, newToken, type RegisterInput } from "./registrants.ts";
import { tryZoom, type ZoomClient } from "./zoom-registration.ts";

export function liveConsent(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.consent_version !== "string" || !b.consent_version.trim() || b.consent_version.length > 64 ||
      typeof b.consent_text !== "string" || !b.consent_text.trim() || b.consent_text.length > 10000 ||
      typeof b.sms_consent !== "boolean") return null;
  return { consent_version: b.consent_version, consent_text: b.consent_text, sms_consent: b.sms_consent };
}

export async function registerLive(db: SupabaseClient, input: RegisterInput, consent: NonNullable<ReturnType<typeof liveConsent>>, zoom: ZoomClient | null) {
  const session = await liveSession(db);
  if (!session) return Response.json({ error: "No live session" }, { status: 404 });
  const { title, short_name, session_date, session_start_iso, session_end_iso } = session.details;
  const { data: seat, error } = await db.rpc("register_live", { p_registration: {
    event_id: session.eventId, session_date, ...consent, first_name: input.first_name,
    email: input.email, email_hash: emailHash(input.email), phone: input.phone || null,
    source: isTestIdentity(input.email) ? "test" : input.source,
    site_registration_id: input.registration_id, attribution: input.attribution, token: newToken(),
  } }).maybeSingle<{ seat_id: string; seat_token: string; ready: boolean; created: boolean }>();
  if (error?.code === "PT409") return Response.json({ error: "Registration conflict" }, { status: 409 });
  if (error) return Response.json({ error: "Could not register" }, { status: 500 });
  if (!seat) return Response.json({ error: "No live session" }, { status: 404 });
  const { seat_id: registrant_id, seat_token: token } = seat;
  const ready = seat.ready || (seat.created && await tryZoom(db, zoom, registrant_id) === "ready");
  return Response.json({
    registrant_id, token, join_url: liveJoinUrl(token), replay_url: "",
    session_date, session_start_iso, session_end_iso, title, short_name, zoom: ready ? "ready" : "pending",
  }, { headers: { "cache-control": "no-store" } });
}
