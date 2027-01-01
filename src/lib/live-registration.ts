import { queueLiveConfirmation, type DeferConfirmation } from "./mailer.ts";
import { isIP } from "node:net";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AILG_LIVE, CHALLENGE, CHALLENGE_NAME, secondDay, liveJoinUrl, signupEvent } from "./live-events.ts";
import { emailHash, isTestIdentity, newToken, replayUrl, type RegisterInput } from "./registrants.ts";
import { tryZoom, type ZoomClient } from "./zoom-registration.ts";
import { activeCampaignConfigured } from "./activecampaign.ts";
import { deliverInvitationConfirmation } from "./invitation-confirmation.ts";
import { tagLiveRegistration } from "./live-window.ts";

function consentTime(value: string) {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:0\d|1[0-4]):\d{2})$/.test(value) ||
      !Number.isFinite(Date.parse(value))) return null;
  // Date.parse can normalize February 30, which PostgreSQL rejects.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().startsWith(day) ? value : null;
}

function consentPage(value: string) {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return null;
  const page = new URL(value);
  const query = new URLSearchParams();
  for (const key of ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) {
    const param = page.searchParams.get(key);
    if (param && param.length <= 200) query.set(key, param);
  }
  const clean = page.origin + page.pathname + (query.size ? "?" + query : "");
  return clean.length <= 2048 ? clean : null;
}

export function liveConsent(body: unknown) {
  if (!body || typeof body !== "object") return null;
  const b = body as Record<string, unknown>;
  if (typeof b.consent_version !== "string" || !b.consent_version.trim() || b.consent_version.length > 64 ||
      typeof b.consent_text !== "string" || !b.consent_text.trim() || b.consent_text.length > 10000 ||
      typeof b.sms_consent !== "boolean") return null;

  // Use evidence from the site that displayed the consent, never the classroom API request headers.
  function evidence(key: string, validate: (value: string) => string | null) {
    const value = b[key];
    if (value == null || value === "") return null;
    const clean = typeof value === "string" && !value.includes("\0") && !/[\uD800-\uDFFF]/u.test(value)
      ? validate(value) : null;
    if (clean === null) console.warn("[live] invalid consent evidence", key);
    return clean;
  }
  return {
    consent_version: b.consent_version, consent_text: b.consent_text, sms_consent: b.sms_consent,
    consent_at: evidence("consent_at", consentTime),
    consent_ip: evidence("consent_ip", ip => isIP(ip) && !ip.includes("%") ? ip : null),
    consent_user_agent: evidence("consent_user_agent", agent => agent.length <= 512 ? agent : null),
    consent_page_url: evidence("consent_page_url", consentPage),
  };
}

export async function registerLive(db: SupabaseClient, input: RegisterInput, consent: NonNullable<ReturnType<typeof liveConsent>>, zoom: ZoomClient | null, receivedAt = new Date().toISOString(), defer: DeferConfirmation) {
  const event = signupEvent(input.event);
  if (!event) return Response.json({ error: "Unknown event" }, { status: 404 });
  const { data: seat, error } = await db.rpc(event === CHALLENGE ? "challenge_register_live" : event === AILG_LIVE ? "register_live" : "kai_register_live", { p_registration: {
    ...(event === CHALLENGE ? { day2_token: newToken() } : {}),
    ...consent, consent_received_at: receivedAt, first_name: input.first_name,
    email: input.email, email_hash: emailHash(input.email), phone: input.phone || null,
    source: isTestIdentity(input.email) ? "test" : input.source,
    site_registration_id: input.registration_id, attribution: input.attribution, token: newToken(),
  } }).maybeSingle<{ seat_id: string; seat_token: string; ready: boolean; created: boolean;
    day2_id: string; day2_created: boolean; day2_ready: boolean; day2_start: string; day2_end: string;
    seat_date: string; starts_at: string; ends_at: string; title: string; short_name: string }>();
  if (error?.code === "PT422") return Response.json({ error: "Invalid registration ID" }, { status: 422 });
  if (error) return Response.json({ error: "Could not register" }, { status: 500 });
  if (!seat) return Response.json({ error: "No live session" }, { status: 404 });
  const { seat_id: registrant_id, seat_token: token } = seat;
  dispatchSeats(db, event, input.email, [seat, ...(event === CHALLENGE ? [{
    seat_id: seat.day2_id, ready: seat.day2_ready, created: seat.day2_created, seat_token: "",
  }] : [])], zoom, defer);
  const ready = seat.ready && (event !== CHALLENGE || seat.day2_ready);
  return Response.json({
    registrant_id, created: seat.created, token, join_url: liveJoinUrl(token),
    replay_url: event === AILG_LIVE ? replayUrl(token, undefined, event) : "",
    session_date: seat.seat_date, session_start_iso: new Date(seat.starts_at).toISOString(),
    session_end_iso: new Date(seat.ends_at).toISOString(),
    ...(event === CHALLENGE
      ? { title: CHALLENGE_NAME, short_name: CHALLENGE_NAME, ...secondDay(seat) }
      : { title: seat.title, short_name: seat.short_name }),
    zoom: ready ? "ready" : "pending",
  }, { headers: { "cache-control": "no-store" } });
}

type SavedSeat = { seat_id: string; seat_token: string; ready: boolean; created: boolean };

// Both form and invitation registrations use the same once-per-insert rules.
function dispatchSeats(db: SupabaseClient, event: string, email: string, seats: SavedSeat[],
  zoom: ZoomClient | null, defer: DeferConfirmation) {
  const [seat] = seats;
  const { seat_id: registrant_id, seat_token: token } = seat;
  if (seat.created && event === AILG_LIVE) {
    queueLiveConfirmation(db, registrant_id, token, defer);
    if (activeCampaignConfigured() && email && !isTestIdentity(email)) {
      defer(() => tagLiveRegistration(email));
    }
  }
  // The stable join link works while Zoom is pending. Only new seats get a
  // first attempt here. The lease and retry sweep cover interrupted callbacks.
  function prepare(id: string, ready: boolean, created: boolean) {
    if (zoom && created && !ready) defer(async () => { await tryZoom(db, zoom, id, 5000); });
  }
  for (const row of seats) prepare(row.seat_id, row.ready, row.created);
}

export async function registerInvitedLive(db: SupabaseClient, link: { code: string; kind: string; email: string },
  zoom: ZoomClient | null, defer: DeferConfirmation) {
  const event = signupEvent(link.kind);
  if (!event) return null;
  const { data, error } = await db.rpc("register_invited_live", {
    p_code: link.code, p_hash: emailHash(link.email), p_tokens: [newToken(), newToken()],
  }).order("night").returns<SavedSeat[]>();
  if (error || !Array.isArray(data) || data.length !== (event === CHALLENGE ? 2 : 1)) return null;
  dispatchSeats(db, event, link.email, data, zoom, defer);
  if (data[0].created) defer(async () => {
    try {
      await deliverInvitationConfirmation(db, data[0].seat_id);
    } catch {
      console.error("[seat-links] live AC confirmation pending");
    }
  });
  return liveJoinUrl(data[0].seat_token);
}
