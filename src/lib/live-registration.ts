import type { SupabaseClient } from "@supabase/supabase-js";
import { liveJoinUrl } from "./live-events.ts";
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
  const { data: seat, error } = await db.rpc("register_live", { p_registration: {
    ...consent, first_name: input.first_name,
    email: input.email, email_hash: emailHash(input.email), phone: input.phone || null,
    source: isTestIdentity(input.email) ? "test" : input.source,
    site_registration_id: input.registration_id, attribution: input.attribution, token: newToken(),
  } }).maybeSingle<{ seat_id: string; seat_token: string; ready: boolean; created: boolean;
    seat_date: string; starts_at: string; ends_at: string; title: string; short_name: string }>();
  if (error?.code === "PT422") return Response.json({ error: "Invalid registration ID" }, { status: 422 });
  if (error) return Response.json({ error: "Could not register" }, { status: 500 });
  if (!seat) return Response.json({ error: "No live session" }, { status: 404 });
  const { seat_id: registrant_id, seat_token: token } = seat;
  const ready = seat.ready || (seat.created && await tryZoom(db, zoom, registrant_id) === "ready");
  return Response.json({
    registrant_id, token, join_url: liveJoinUrl(token), replay_url: "",
    session_date: seat.seat_date, session_start_iso: new Date(seat.starts_at).toISOString(),
    session_end_iso: new Date(seat.ends_at).toISOString(), title: seat.title, short_name: seat.short_name,
    zoom: ready ? "ready" : "pending",
  }, { headers: { "cache-control": "no-store" } });
}
