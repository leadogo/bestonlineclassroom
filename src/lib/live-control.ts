import type { SupabaseClient } from "@supabase/supabase-js";
import { pageAll } from "./db.ts";
import { AILG_LIVE, liveEventsEnabled } from "./live-events.ts";
import { toE164 } from "./sms-opt-out.ts";

type Env = Record<string, string | undefined>;
type Visit = {
  participant_key: string;
  registrant_id: string | null;
  kind: "join" | "leave";
  received_at: string;
};
type Seat = { id: string; phone: string | null; sms_consent: boolean | null; blocked_at: string | null };
type Occurrence = {
  event_id: string; session_date: string; starts_at: string; ends_at: string;
  status?: string; zoom_starts_at?: string | null; zoom_ends_at?: string | null;
};

export function canPreview(role: string | undefined, event: string, date: unknown, env: Env = process.env) {
  if (role !== "admin" || event !== AILG_LIVE || !liveEventsEnabled(env) || env.live_control_enabled !== "1") return false;
  if (date === undefined) return true;
  return typeof date === "string" && /^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date))
    && new Date(date).toISOString().slice(0, 10) === date;
}

// The desk follows Zoom even when the advertised time moves. Keep the session
// available through end + 60 minutes, including when opening the undated URL.
async function controlSession(db: SupabaseClient, date: string | undefined, now: Date, directory: boolean) {
  const extra = directory ? ",status,zoom_starts_at,zoom_ends_at" : ""; // 060 works before 067.
  const query = db.from("live_sessions").select("event_id,session_date,starts_at,ends_at,event:events!inner(slug)" + extra)
    .eq("event.slug", AILG_LIVE).eq("event.join_mode", "zoom");
  if (date) query.eq("session_date", date);
  const { data, error } = await query.overrideTypes<Occurrence[], { merge: false }>();
  if (error) throw new Error("Session lookup failed");
  return data.filter(row => row.status !== "Vacation").map(row => ({
    eventId: row.event_id, day: row.session_date,
    start: Date.parse(row.zoom_starts_at ?? row.starts_at), end: Date.parse(row.zoom_ends_at ?? row.ends_at),
  })).sort((a, b) => a.start - b.start).find(row => date ? row.day === date : row.end + 60 * 60_000 >= +now);
}

// MAR-42 / 068. Oldest first, so the final row for a connection wins.
// 'leave' sorts after 'join' on a Zoom timestamp tie. Arrival time is only for display.
async function attendance(db: SupabaseClient, eventId: string, date: string) {
  const rows = await pageAll<Visit>((from, to) => db.from("live_attendance_events")
    .select("participant_key, registrant_id, kind, received_at")
    .eq("event_id", eventId).eq("session_date", date)
    .order("occurred_at").order("event_ts").order("kind").order("id").range(from, to));
  const latest = new Map<string, Visit>();
  const seen = new Set<string>();
  let lastDelivery = 0;
  for (const row of rows) {
    latest.set(row.participant_key, row);
    if (row.registrant_id) seen.add(row.registrant_id);
    lastDelivery = Math.max(lastDelivery, Date.parse(row.received_at));
  }
  const present = new Set<string>();
  for (const row of latest.values()) {
    if (row.kind === "join" && row.registrant_id) present.add(row.registrant_id);
  }
  return { seen, present, lastDelivery };
}

export async function audience(db: SupabaseClient, date: string | undefined, optOuts: () => Promise<Set<string>>,
  now = new Date(), env: Env = process.env) {
  const session = await controlSession(db, date, now, env.live_directory_enabled === "1");
  if (!session) return null;
  const { eventId, day, start, end } = session;
  const base = { date: day, start, end, checked: +now };
  const empty = { room: null, booking: null, noShows: null, lastDelivery: null };
  if (+now < start - 30 * 60_000 || +now > end + 60 * 60_000) {
    return { ...base, ...empty, feed: "outside" as const };
  }

  const feed = env.zoom_attendance_enabled === "1" ? await attendance(db, eventId, day).catch(() => null) : null;
  if (feed && !feed.lastDelivery) return { ...base, ...empty, feed: "waiting" as const };
  const status = feed
    ? { feed: "zoom" as const, room: feed.present.size, lastDelivery: feed.lastDelivery }
    : { feed: "clicks" as const, room: null, lastDelivery: null };

  try {
    const [seats, stopped, targets] = await Promise.all([
      pageAll<Seat>((from, to) => db.from("registrants").select("id, phone, sms_consent, blocked_at")
        .eq("event_id", eventId).eq("session_date", day).neq("source", "test").order("id").range(from, to)),
      optOuts(),
      feed?.present ?? pageAll<{ registrant_id: string }>((from, to) => db.from("link_clicks").select("registrant_id")
        .eq("event_id", eventId).eq("session_date", day).eq("path", "zoom").eq("outcome", "live").eq("bot", false)
        .gte("at", new Date(start - 30 * 60_000).toISOString()).lte("at", now.toISOString())
        .order("id").range(from, to)).then(rows => new Set(rows.map(row => row.registrant_id))),
    ]);
    const eligible = seats.filter(seat => {
      const phone = toE164(seat.phone);
      return !seat.blocked_at && seat.sms_consent === true && phone && !stopped.has(phone);
    });
    return {
      ...base, ...status,
      booking: eligible.filter(seat => targets.has(seat.id)).length,
      noShows: feed && +now >= start && +now < start + 15 * 60_000
        ? eligible.filter(seat => !feed.seen.has(seat.id)).length : null,
    };
  } catch {
    // A missing STOP list or partial read must never look like an eligible audience.
    return { ...base, ...empty, ...status };
  }
}

export type Preview = NonNullable<Awaited<ReturnType<typeof audience>>>;
