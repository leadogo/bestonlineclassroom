import type { SupabaseClient } from "@supabase/supabase-js";
import { buildCalendar, buildInvite, stamp } from "./ics.ts";
import { CHALLENGE_NAME, liveJoinUrl, type ChallengePair } from "./live-events.ts";

export const providers = { google: "Google", outlook: "Outlook", apple: "Apple", ics: "ICS" } as const;
export type Provider = keyof typeof providers;

export function isProvider(value: string): value is Provider {
  return Object.hasOwn(providers, value);
}

export function deviceCalendar(agent: string) {
  return /iPhone|iPad|Macintosh|Mac OS X/i.test(agent) && !/Android/i.test(agent) ? "apple" : "google";
}

type Session = { starts_at: string; ends_at: string; session_date: string };

// Keep the current occurrence until its scheduled end, then offer the next one.
export async function nextCalendarSession(db: SupabaseClient, seat: { event_id: string; session_date: string }, now = new Date()) {
  const { data, error } = await db.from("live_sessions")
    .select("session_date, starts_at, ends_at").eq("event_id", seat.event_id)
    .gte("session_date", seat.session_date).gt("ends_at", now.toISOString())
    .neq("status", "Vacation").order("starts_at").order("session_date").limit(1).maybeSingle<Session>();
  if (error) throw new Error("Calendar unavailable");
  return data;
}

function calendarEntry(session: Session, title: string, code: string) {
  const url = liveJoinUrl(code);
  return {
    title, url, start: new Date(session.starts_at), end: new Date(session.ends_at),
    description: "Your private link to join the training: " + url,
    uid: code + "-" + session.session_date + "@join.bookmoreshowings.com",
  };
}

export function nextCalendarUrl(session: Session, title: string, code: string, provider: "google" | "outlook") {
  const { url, description, start, end } = calendarEntry(session, title, code);
  if (provider === "google") {
    return "https://calendar.google.com/calendar/render?" + new URLSearchParams({
      action: "TEMPLATE", text: title, dates: stamp(start) + "/" + stamp(end), location: url, details: description,
    });
  }
  return "https://outlook.office.com/calendar/0/deeplink/compose?" + new URLSearchParams({
    path: "/calendar/action/compose", rru: "addevent", subject: title, startdt: start.toISOString(),
    enddt: end.toISOString(), location: url, body: description,
  });
}

export function calendarFile(session: Session, title: string, code: string) {
  return buildInvite(calendarEntry(session, title, code));
}

export function challengeCalendar(pair: ChallengePair, code: string) {
  return buildCalendar([[pair.starts_at, pair.ends_at], [pair.day2_start, pair.day2_end]].map(([starts_at, ends_at], i) =>
    calendarEntry({ starts_at, ends_at, session_date: pair.seat_date + "-" + (i + 1) },
      CHALLENGE_NAME + (i ? " • Day 2 • AI Day" : " • Day 1 • AI Appointments"), code)
  ));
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
