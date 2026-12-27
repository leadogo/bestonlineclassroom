import { buildInvite, stamp } from "./ics.ts";
import { liveJoinUrl } from "./live-events.ts";

export const providers = { google: "Google", outlook: "Outlook", apple: "Apple", ics: "ICS" } as const;
export type Provider = keyof typeof providers;

export function isProvider(value: string): value is Provider {
  return Object.hasOwn(providers, value);
}

type Session = { starts_at: string; ends_at: string; short_name: string; session_date: string };

export function calendarEntry(session: Session, code: string, provider: Provider) {
  const url = liveJoinUrl(code);
  const title = session.short_name;
  const description = "Your private link to join the training: " + url;
  const start = new Date(session.starts_at);
  const end = new Date(session.ends_at);
  if (provider === "google") {
    const query = new URLSearchParams({
      action: "TEMPLATE", text: title, dates: stamp(start) + "/" + stamp(end), location: url, details: description,
    });
    return { location: "https://calendar.google.com/calendar/render?" + query };
  }
  if (provider === "outlook") {
    const query = new URLSearchParams({
      path: "/calendar/action/compose", rru: "addevent", subject: title, startdt: start.toISOString(),
      enddt: end.toISOString(), location: url, body: description,
    });
    return { location: "https://outlook.office.com/calendar/0/deeplink/compose?" + query };
  }
  return { file: buildInvite({
    start, end, title, url, description, uid: code + "-" + session.session_date + "@join.bookmoreshowings.com",
  }) };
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
