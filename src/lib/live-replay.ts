import type { SupabaseClient } from "@supabase/supabase-js";

type Occurrence = { starts_at: string; ends_at: string; recording_url: string | null };

export function replayWindow(session: Occurrence, now: number) {
  const start = Date.parse(session.starts_at);
  const end = Date.parse(session.ends_at);
  const expiresAt = start + 48 * 3_600_000;
  if (!(start < end)) return null;
  if (now >= expiresAt) return { state: "expired" } as const;
  if (now < end) return { state: "early" } as const;
  if (!session.recording_url) return { state: "processing" } as const;
  return { state: "open", expiresAt, url: session.recording_url } as const;
}

// The recording belongs to one occurrence. Never fall back to the daily room or a later upload.
export async function liveReplay(db: SupabaseClient, seat: { event_id: string; session_date: string }) {
  const { data, error } = await db.from("live_sessions").select("starts_at, ends_at, recording_url")
    .eq("event_id", seat.event_id).eq("session_date", seat.session_date)
    .neq("status", "Vacation").maybeSingle<Occurrence>();
  return error || !data ? null : replayWindow(data, Date.now());
}
