// One rule decides every instant in the app: an event runs one session a day at its start time in its
// timezone, lasting exactly as long as its video. Today's session is the one until it starts, then tomorrow's,
// so an opt-in at 17:01 is for tomorrow while one at 16:59 is for today. Callers ask at the moment they need
// it and never cache the answer. Copied from the site's daily-schedule.ts with the constants turned into a
// Schedule argument; the EasyWebinar and ActiveCampaign helpers stayed behind.
import { partsInTz, zoned } from "./tz.ts";

export type Schedule = {
  /** IANA zone, e.g. America/New_York */
  timezone: string;
  startHour: number;
  startMinute: number;
  /** The video's length: the session ends exactly when the recording does. */
  seconds: number;
  /** Weekdays with a session, 0 = Sunday … 6 = Saturday. All seven = daily. */
  days?: number[];
  offDays?: readonly string[];
};

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const runsOn = (s: Schedule, weekday: number) => (s.days && s.days.length ? s.days : ALL_DAYS).includes(weekday);

/** Fallback only when the Funnel Calendar has no usable snapshot. */
export const BLACKOUT_DATES: readonly string[] = ["2026-12-24", "2026-12-25"];
const EASTERN = "America/New_York";

export type Session = {
  start: Date;
  end: Date;
  /** YYYY-MM-DD, the session's calendar date in the event's timezone. */
  date: string;
};

export type RoomState = {
  state: "countdown" | "live" | "ended";
  session: Session;
  /** Seconds into the recording right now, clamped to [0, seconds]. 0 before the start. */
  offsetSeconds: number;
};

/** Tonight's event: 7:00 PM Eastern (pinned from 1 Nov 2026), the 139m46s recording. The seed script and tests use it; routes read the DB. */
export const AILG_R: Schedule = { timezone: "America/New_York", startHour: 19, startMinute: 0, seconds: 8386 };

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The calendar date of an instant in the schedule's zone. */
export function localDate(s: Schedule, d: Date): string {
  const p = partsInTz(d, s.timezone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

/** YYYY-MM-DD in America/New_York, the zone the holiday blackout is keyed on. */
export function easternCalendarDate(now: Date = new Date()): string {
  const p = partsInTz(now, EASTERN);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function isBlackoutDate(date: string | null | undefined, days: readonly string[] = BLACKOUT_DATES): boolean {
  return Boolean(date && days.includes(date));
}

/** True when `now` falls on a blackout Eastern calendar date, whatever the clock time. */
export function isBlackoutNow(now: Date = new Date(), days: readonly string[] = BLACKOUT_DATES): boolean {
  return isBlackoutDate(easternCalendarDate(now), days);
}

/** A session is blacked out when its local date or its Eastern calendar date is a holiday. */
export function isBlackoutSession(session: Session, days: readonly string[] = BLACKOUT_DATES): boolean {
  return isBlackoutDate(session.date, days) || isBlackoutDate(easternCalendarDate(session.start), days);
}

function sessionAt(s: Schedule, year: number, month: number, day: number): Session {
  const start = zoned(year, month, day, s.startHour, s.startMinute, s.timezone);
  return { start, end: new Date(start.getTime() + s.seconds * 1000), date: localDate(s, start) };
}

/**
 * The evergreen rule: today's session until it starts, then the next day the webinar runs. At the start instant
 * it is already the next one. Days the webinar does not run are skipped.
 */
export function nextSession(s: Schedule, now: Date = new Date()): Session {
  const p = partsInTz(now, s.timezone);
  for (let add = 0; add < 16 + 7 * (s.offDays?.length ?? 0); add++) {
    const c = sessionAt(s, p.year, p.month, p.day + add);
    if (!runsOn(s, partsInTz(c.start, s.timezone).weekday)) continue;
    if (isBlackoutSession(c, s.offDays)) continue;
    if (add === 0 && now.getTime() >= c.start.getTime()) continue;
    return c;
  }
  return sessionAt(s, p.year, p.month, p.day + 1);
}

/** The session on a given local calendar date (YYYY-MM-DD), e.g. the one a registrant was booked for. Null if malformed or a day the webinar does not run. */
export function sessionFor(s: Schedule, date: string | null | undefined): Session | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? "");
  if (!m) return null;
  const c = sessionAt(s, Number(m[1]), Number(m[2]), Number(m[3]));
  return runsOn(s, partsInTz(c.start, s.timezone).weekday) ? c : null;
}

/** The session in progress right now (today's, or yesterday's still running past midnight), otherwise the next one. Blackout nights are treated as not running. */
export function currentOrNextSession(s: Schedule, now: Date = new Date()): Session {
  const running = (d: Session | null) => Boolean(d && d.start.getTime() <= now.getTime() && now.getTime() < d.end.getTime());
  const tonight = sessionFor(s, localDate(s, now));
  if (tonight && running(tonight) && !isBlackoutSession(tonight, s.offDays)) return tonight;
  const yesterday = sessionFor(s, localDate(s, new Date(now.getTime() - 86_400_000)));
  if (yesterday && running(yesterday) && !isBlackoutSession(yesterday, s.offDays)) return yesterday;
  return nextSession(s, now);
}

/**
 * The session a new signup or guest seat may be booked onto. A submitted blackout date is treated as invalid
 * and rolls forward to `nextSession()`, the same as a missing or malformed date. `sessionFor()` stays unchanged
 * so existing registrants keep the date already stored on their row.
 */
export function signupSession(s: Schedule, date: string | null | undefined, now: Date = new Date()): Session {
  const found = sessionFor(s, date);
  if (found && !isBlackoutSession(found, s.offDays)) return found;
  return nextSession(s, now);
}

/** Live playback is closed on a blackout Eastern date; `kind=replay` stays open. */
export function liveVideoAllowed(now: Date = new Date(), kind?: string | null, days: readonly string[] = BLACKOUT_DATES): boolean {
  return kind === "replay" || !isBlackoutNow(now, days);
}

/** William's approved holiday wording. `next` is the next valid training session. */
export function holidayNotice(next: Session, timezone: string): string {
  const day = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long", month: "long", day: "numeric" }).format(next.start);
  const notice = next.date === "2026-12-26" ? "We're off for the holidays — no training session on Dec 24–25." : "There’s no training session today.";
  return `${notice} Our next training session is ${day} at ${eventStartLabel(next.start, timezone)}.`;
}

/**
 * What the room shows right now. With a registrant's `date` the answer is about that session (past → ended,
 * future → countdown); without one it is tonight's session while it runs, else a countdown to the next, so an
 * undated visit never sees "ended".
 */
export function roomState(s: Schedule, now: Date = new Date(), date?: string | null): RoomState {
  const session = (date ? sessionFor(s, date) : null) ?? currentOrNextSession(s, now);
  const elapsed = Math.floor((now.getTime() - session.start.getTime()) / 1000);
  const offsetSeconds = Math.min(Math.max(elapsed, 0), s.seconds);
  const state = now.getTime() < session.start.getTime() ? "countdown" : now.getTime() >= session.end.getTime() ? "ended" : "live";
  return { state, session, offsetSeconds };
}

/** Among several webinars: the one running right now, otherwise the one whose next session starts first. Null when there are none. */
export function pickRunningOrNext<T extends { timezone: string; start_time: string; video_seconds: number | null; days?: number[] | null }>(events: T[], now: Date = new Date(), offDays?: readonly string[]): T | null {
  let best: { event: T; running: boolean; start: number } | null = null;
  for (const e of events) {
    const s = currentOrNextSession(scheduleOf(e, offDays), now);
    const running = s.start.getTime() <= now.getTime() && now.getTime() < s.end.getTime();
    const cand = { event: e, running, start: s.start.getTime() };
    if (!best || (cand.running && !best.running) || (cand.running === best.running && cand.start < best.start)) best = cand;
  }
  return best?.event ?? null;
}

/** The Schedule for an `events` row (`start_time` is Postgres `time`: "17:00:00" or "17:00"). */
export function scheduleOf(event: { timezone: string; start_time: string; video_seconds: number | null; days?: number[] | null }, offDays?: readonly string[]): Schedule {
  const m = /^(\d{1,2}):(\d{2})/.exec(event.start_time);
  if (!m) throw new Error(`Bad start_time: ${event.start_time}`);
  return { ...(offDays && { offDays }), timezone: event.timezone, startHour: Number(m[1]), startMinute: Number(m[2]), seconds: event.video_seconds ?? 0, days: event.days && event.days.length ? event.days : ALL_DAYS };
}

/**
 * When a session's replay opens: the later of the session's end and `opensAt` ("HH:MM", local, on the session's
 * day); the end alone when blank. ailg-r opens at 8 PM so the room ends clean and the link matches the emails.
 */
export function replayOpensAt(session: Session, opensAt: string | null | undefined, timezone: string): Date {
  const m = /^(\d{1,2}):(\d{2})/.exec(opensAt ?? "");
  if (!m) return session.end;
  const [y, mo, d] = session.date.split("-").map(Number);
  const at = zoned(y, mo, d, Number(m[1]), Number(m[2]), timezone);
  return at.getTime() > session.end.getTime() ? at : session.end;
}

const ZONES: Array<[string, string]> = [
  ["Pacific", "America/Los_Angeles"],
  ["Mountain", "America/Denver"],
  ["Central", "America/Chicago"],
  ["Eastern", "America/New_York"],
];

/** [["Pacific", "4 PM"], ["Mountain", "5 PM"], …] computed from the session start, for the countdown page. */
export function fourZones(session: Session): Array<[string, string]> {
  const onTheHour = session.start.getUTCMinutes() === 0;
  return ZONES.map(([label, tz]) => [label, new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", ...(onTheHour ? {} : { minute: "2-digit" }) }).format(session.start)]);
}

/** Generic abbreviation for an IANA zone ("ET", "MT"), the same letters on both sides of a DST change. */
export function zoneAbbrev(instant: Date, timezone: string): string {
  const raw = new Intl.DateTimeFormat("en-US", { timeZone: timezone, timeZoneName: "shortGeneric" }).formatToParts(instant).find((p) => p.type === "timeZoneName")?.value;
  // "MT (Canada)" after Alberta's clocks stop changing; the badge wants the short name.
  return (raw ?? timezone).replace(/\s*\([^)]*\)$/, "");
}

/**
 * The join-card clock in the event's own zone: "7:00 PM ET". The abbreviation comes from `timezone`,
 * so a 7 PM Eastern session is never labeled MT, and a 5 PM Mountain session is never labeled ET.
 */
export function eventStartLabel(start: Date, timezone: string): string {
  const time = new Intl.DateTimeFormat("en-US", { timeZone: timezone, hour: "numeric", minute: "2-digit" }).format(start).replace(/[\u202f\u00a0]/g, " ");
  return `${time} ${zoneAbbrev(start, timezone)}`;
}
