import type { SupabaseClient } from "@supabase/supabase-js";
import { challengeLiveEnabled, kaiLiveEnabled } from "./switches.ts";

export const AILG_LIVE = "ailg-l";
export const KAI_LIVE = "kai-live";
export const CHALLENGE = "challenge";
export type LiveSlug = typeof CHALLENGE | typeof AILG_LIVE | typeof KAI_LIVE;

// Webinar IDs and calendar titles live in events (060) and the directory (067).
// FREA owns signup fields. Never substitute the AILG settings for MAR-76.
export const liveConfig = {
  [AILG_LIVE]: { signup: "/live-training", ac: { fields: "AILGL", tags: "ailg-l" } },
  [CHALLENGE]: { signup: "/challenge", ac: { fields: null, tags: null } },
  [KAI_LIVE]: { signup: "/katherine", ac: { fields: null, tags: null } },
} as const;

export function signupEvent(slug: string | null, env: Record<string, string | undefined> = process.env) {
  if (slug === CHALLENGE && challengeLiveEnabled(env)) return slug;
  if (slug === AILG_LIVE || (slug === KAI_LIVE && kaiLiveEnabled(env))) return slug;
  return null;
}

export function liveEventsEnabled(env: Record<string, string | undefined> = process.env) {
  return env.live_events_enabled === "1";
}

export function liveOff() {
  return Response.json({ error: "live events are off" }, { status: 503 });
}

export function liveJoinUrl(token: string) {
  return "https://join.bookmoreshowings.com/" + token;
}

export type ChallengePair = {
  event_id: string; seat_date: string; title: string; short_name: string;
  starts_at: string; ends_at: string; day2_start: string; day2_end: string;
};

export function secondDay(pair: Pick<ChallengePair, "day2_start" | "day2_end">) {
  return { day2_start_iso: new Date(pair.day2_start).toISOString(), day2_end_iso: new Date(pair.day2_end).toISOString() };
}

export async function challengePair(db: SupabaseClient, date?: string) {
  const { data, error } = await db.rpc("challenge_pair", { p_date: date ?? null }).maybeSingle<ChallengePair>();
  if (error) throw new Error("Challenge lookup failed");
  return data;
}

type Occurrence = {
  event_id: string;
  session_date: string;
  starts_at: string;
  ends_at: string;
  directory?: { title?: string; short_name?: string } | null;
  event: { slug: string; full_title: string; short_name: string };
};

// With a date, retrieve the registrant's actual session even after it ended.
// Recovery and the admin desk include the running session. Sign-ups close at start.
export async function liveSession(db: SupabaseClient, {
  event = AILG_LIVE, date, by = "end", now = new Date(),
}: { event?: LiveSlug; date?: string; by?: "start" | "end"; now?: Date } = {}) {
  if (!signupEvent(event)) return null;
  if (event === CHALLENGE) {
    const pair = await challengePair(db, date);
    return pair && { eventId: pair.event_id, details: {
      event, title: pair.title, short_name: pair.short_name, session_date: pair.seat_date,
      session_start_iso: new Date(pair.starts_at).toISOString(), session_end_iso: new Date(pair.ends_at).toISOString(),
      ...secondDay(pair),
    } };
  }
  // Turning off the writer freezes the cache. Match register_live even after switch-off.
  const query = db.from("live_sessions")
    .select("event_id, session_date, starts_at, ends_at, directory, event:events!inner(slug, full_title, short_name)")
    .eq("event.slug", event).eq("event.join_mode", "zoom").neq("status", "Vacation");
  const cutoff = by === "start" ? "starts_at" : "ends_at";
  const result = await (date ? query.eq("session_date", date) : query.gt(cutoff, now.toISOString()))
    .order("starts_at").limit(1).maybeSingle<Occurrence>();
  if (result.error) throw new Error("Session lookup failed");
  const row = result.data;
  if (!row) return null;
  return {
    eventId: row.event_id,
    details: {
      event: row.event.slug,
      title: row.directory?.title || row.event.full_title,
      short_name: row.directory?.short_name || row.event.short_name,
      session_date: row.session_date,
      session_start_iso: new Date(row.starts_at).toISOString(),
      session_end_iso: new Date(row.ends_at).toISOString(),
    },
  };
}

export async function saveAnswer(db: SupabaseClient, token: string, want: string) {
  const args = { p_token: token, p_want: want };
  let result = await db.rpc("save_live_answer", args);
  if (!result.error && result.data === false && kaiLiveEnabled()) result = await db.rpc("kai_save_live_answer", args);
  if (!result.error && result.data === false && challengeLiveEnabled()) result = await db.rpc("challenge_save_live_answer", args);
  if (result.error) throw new Error("Answer update failed");
  return result.data === true;
}
