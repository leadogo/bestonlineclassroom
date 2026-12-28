import type { SupabaseClient } from "@supabase/supabase-js";

export const AILG_LIVE = "ailg-l";

export function liveEventsEnabled(env: Record<string, string | undefined> = process.env) {
  return env.live_events_enabled === "1";
}

export function liveOff() {
  return Response.json({ error: "live events are off" }, { status: 503 });
}

export function liveJoinUrl(token: string) {
  return "https://join.bookmoreshowings.com/" + token;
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
  date, by = "end", now = new Date(),
}: { date?: string; by?: "start" | "end"; now?: Date } = {}) {
  const directory = process.env.live_directory_enabled === "1";
  const query = db.from("live_sessions")
    .select(`event_id, session_date, starts_at, ends_at, ${directory ? "directory," : ""} event:events!inner(slug, full_title, short_name)`)
    .eq("event.slug", AILG_LIVE).eq("event.join_mode", "zoom");
  if (directory) query.neq("status", "Vacation");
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
  const result = await db.rpc("save_live_answer", { p_token: token, p_want: want });
  if (result.error) throw new Error("Answer update failed");
  return result.data === true;
}
