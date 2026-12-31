import type { SupabaseClient } from "@supabase/supabase-js";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, signupEvent } from "./live-events.ts";

type Night = {
  event: { slug: string };
  session: string | null;
  session_date: string;
  status: string;
  starts_at: string;
  ends_at: string;
};

const open = (row: Night) => row.status === "On" || row.status === "Moved";
const iso = (time: string) => new Date(time).toISOString();

// Registration rolls at Day 1, but the bio link stays on Challenge until Day 2.
// Require both open nights of the same Monday/Tuesday pair, as in challenge_pair.
export function upcomingEvents(rows: Night[], now: number) {
  const second = new Map(rows.filter(r => r.event.slug === CHALLENGE && r.session === "d2" && open(r))
    .map(r => [r.session_date, r]));
  return rows.flatMap(row => {
    const event = signupEvent(row.event.slug);
    if (!event || !open(row)) return [];
    let day2;
    if (event === CHALLENGE) {
      const date = new Date(row.session_date);
      if (row.session !== "d1" || date.getUTCDay() !== 1) return [];
      date.setUTCDate(date.getUTCDate() + 1);
      day2 = second.get(date.toISOString().slice(0, 10));
      if (!day2 || Date.parse(day2.starts_at) <= Date.parse(row.ends_at)) return [];
    }
    if (Date.parse((day2 ?? row).starts_at) <= now) return [];
    return [{
      event, status: row.status, session_date: row.session_date,
      session_start_iso: iso(row.starts_at), session_end_iso: iso(row.ends_at),
      ...(day2 && { day2_start_iso: iso(day2.starts_at), day2_end_iso: iso(day2.ends_at) }),
    }];
  });
}

export async function readUpcoming(db: SupabaseClient, now = Date.now(), onlyOn = false) {
  const { data, error } = await db.from("live_sessions")
    .select("session_date, session, starts_at, ends_at, status, event:events!inner(slug)")
    .eq("event.join_mode", "zoom").in("event.slug", [AILG_LIVE, KAI_LIVE, CHALLENGE])
    .in("status", onlyOn ? ["On"] : ["On", "Moved"])
    .gte("starts_at", new Date(now - 48 * 3600_000).toISOString())
    .order("starts_at").limit(400).returns<Night[]>();
  if (error || !data) throw Error("Schedule unavailable");
  return { events: upcomingEvents(data, now) };
}
