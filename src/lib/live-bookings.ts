import type { SupabaseClient } from "@supabase/supabase-js";
import { callDetails, type CallDetails } from "./booking-ac.ts";
import { challengeDay } from "./challenge-booking.ts";
import { easternCalendarDate } from "./daily-schedule.ts";
import { phoneDigits } from "./cta.ts";
import { AILG_LIVE, CHALLENGE, CHALLENGE_NAME } from "./live-events.ts";
import { TOKEN_RE, UUID_RE } from "./registrants.ts";

export type IncomingBooking = CallDetails & {
  external_id: string; booked_at: string; status?: string | null; utm_term?: string | null;
  email?: string | null; phone?: string | null; name?: string | null; rid?: string | null;
};

// getEvent intentionally excludes Zoom. Keep this lookup local to the authenticated
// booking import so live registrants never enter recorded-room outreach.
export async function liveBookings(db: SupabaseClient, bookings: IncomingBooking[], slug: typeof CHALLENGE | typeof AILG_LIVE) {
  const challenge = slug === CHALLENGE;
  const { data: event, error } = await db.from("events").select("id").eq("slug", slug).eq("join_mode", "zoom").maybeSingle();
  if (error) throw Error("Live lookup failed");
  if (!event) return null;
  const { data: sessions, error: unavailable } = await db.from("live_sessions").select("session_date,session")
    .eq("event_id", event.id).neq("status", "Vacation").order("session_date", { ascending: false });
  if (unavailable) throw Error("Live sessions unavailable");

  const results = [];
  for (const booking of bookings) {
    const at = Date.parse(booking.booked_at);
    if (!booking.external_id || !Number.isFinite(at)) continue;
    const term = challenge ? booking.utm_term : null;
    const candidates = term === "d1" || term === "d2"
      ? sessions.filter(s => challengeDay(s.session_date, s.session) === term) : sessions;
    // A chat link retains its day across midnight. A booking before the
    // first session (including the host's test) belongs to that first pair.
    const date = easternCalendarDate(new Date(at));
    const session = candidates.find(s => s.session_date <= date) ?? candidates.at(-1);
    if (!session && term === "d2") {
      console.warn("[challenge-bookings] No Day 2 session, skipping booking", { external_id: booking.external_id });
      continue;
    }
    if (!session) throw Error("Live session missing");
    const { session_date } = session;
    const day = challenge ? challengeDay(session_date, session.session) : null;
    const email = booking.email?.trim().toLowerCase() || null;
    const digits = phoneDigits(booking.phone);
    const seats = () => db.from("registrants").select("id").eq("event_id", event.id).eq("session_date", session_date);
    // For Challenge the site registration ID belongs to Day 1. Never attach its seat to Day 2.
    const rid = booking.rid;
    let seat = rid && UUID_RE.test(rid) ? (await seats().or("id.eq." + rid + ",site_registration_id.eq." + rid).maybeSingle()).data
      : rid && TOKEN_RE.test(rid) ? (await seats().eq("token", rid).maybeSingle()).data : null;
    if (!seat && email) seat = (await seats().eq("email", email).maybeSingle()).data;
    if (!seat && digits.length >= 10) seat = (await seats().like("phone", "%" + digits.slice(-10)).maybeSingle()).data;

    const external_id = String(booking.external_id), status = booking.status ?? "scheduled";
    const saved = await db.from("bookings").upsert({
      ...callDetails(booking), source: "iclosed", external_id, event_id: event.id, session_date, registrant_id: seat?.id ?? null,
      email, phone: booking.phone ?? null, name: booking.name ?? null, booked_at: new Date(at).toISOString(), status,
    }, { onConflict: "source,external_id" });
    if (saved.error) throw Error("Live booking storage failed");
    results.push({ external_id, session_date, matched: !!seat, status, event_key: slug,
      ...(day ? { utm_term: day, label: CHALLENGE_NAME + (day === "d2" ? " · Day 2" : " · Day 1") } : {}) });
  }
  return { results, stored: results.length, matched: results.filter(row => row.matched).length };
}
