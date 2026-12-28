import type { SupabaseClient } from "@supabase/supabase-js";
import { pageAll } from "./db.ts";
import { buildCalendar } from "./ics.ts";
import { liveJoinUrl } from "./live-events.ts";

export const providers = { google: "Google", outlook: "Outlook", apple: "Apple", ics: "ICS" } as const;
export type Provider = keyof typeof providers;

export function isProvider(value: string): value is Provider {
  return Object.hasOwn(providers, value);
}

type Session = { starts_at: string; ends_at: string; session_date: string };

// The event ID comes from live_link, which only resolves unblocked ailg-l seats.
// An older seat can download future dates without claiming a new Zoom seat.
export function calendarSessions(db: SupabaseClient, eventId: string, now = new Date()) {
  return pageAll<Session>((from, to) => db.from("live_sessions")
    .select("session_date, starts_at, ends_at").eq("event_id", eventId).gt("starts_at", now.toISOString())
    .order("starts_at").order("session_date").range(from, to));
}

export function calendarFile(sessions: Session[], title: string, code: string) {
  const url = liveJoinUrl(code);
  return buildCalendar(sessions.map(session => ({
    start: new Date(session.starts_at), end: new Date(session.ends_at), title, url,
    description: "Your private link to join the training: " + url,
    uid: code + "-" + session.session_date + "@join.bookmoreshowings.com",
  })));
}

export type CalendarTap = { at: string; src: string | null };

export function dailyCalendarCounts(taps: CalendarTap[]) {
  const days = new Map<string, Record<Provider, number>>();
  const eastern = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
  for (const { at, src } of taps) {
    if (!src || !isProvider(src)) continue;
    const date = eastern.format(new Date(at));
    const counts = days.get(date) ?? { google: 0, outlook: 0, apple: 0, ics: 0 };
    counts[src]++;
    days.set(date, counts);
  }
  return [...days.entries()].sort(([a], [b]) => b.localeCompare(a));
}
