import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { calendarFile, calendarSessions, dailyCalendarCounts, isProvider } from "./live-calendar.ts";
import { calendarInvite } from "./ics.ts";

const session = {
  session_date: "2027-07-08", short_name: "AI Appointments LIVE Training",
  starts_at: "2027-07-08T23:00:00Z", ends_at: "2027-07-09T01:00:00Z",
};
const code = "abcdefghjkmn";
const link = "https://join.bookmoreshowings.com/" + code;

test("one download covers every remaining date across DST, with stable private links and no recurrence", async () => {
  const schedule = [
    ["2027-01-05", "2027-01-06T00:00:00Z"], ["2027-01-19", "2027-01-20T00:00:00Z"],
    ["2027-02-02", "2027-02-03T00:00:00Z"], ["2027-02-16", "2027-02-17T00:00:00Z"],
    ["2027-03-16", "2027-03-16T23:00:00Z"],
  ].map(([session_date, starts_at]) => ({ session_date, starts_at, ends_at: new Date(Date.parse(starts_at) + 7200000).toISOString() }));
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async url => {
    const q = new URL(String(url)).searchParams;
    assert.equal(q.get("event_id"), "eq.live");
    assert.equal(q.get("order"), "starts_at.asc,session_date.asc");
    const from = Number(q.get("offset"));
    const cutoff = Date.parse(q.get("starts_at")!.slice(3));
    return Response.json(schedule.filter(s => Date.parse(s.starts_at) > cutoff).slice(from, from + 2));
  } } });
  const starts = ["20270106T000000Z", "20270120T000000Z", "20270203T000000Z", "20270217T000000Z", "20270316T230000Z"];
  for (const [index, now] of ["2026-12-28T00:00:00Z", ...schedule.map(s => s.starts_at)].entries()) {
    const dates = await calendarSessions(db, "live", new Date(now));
    assert.deepEqual(dates, schedule.slice(index));
    if (!dates.length) continue;
    const file = calendarFile(dates, session.short_name, code);
    for (const line of file.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
    const flat = file.replace(/\r\n /g, "");
    assert.equal(flat.match(/BEGIN:VCALENDAR/g)?.length, 1);
    assert.equal(flat.match(/END:VCALENDAR/g)?.length, 1);
    assert.doesNotMatch(flat, /RRULE|ATTENDEE|ORGANIZER|zoom\.us|METHOD:/);
    const events = flat.split("BEGIN:VEVENT\r\n").slice(1);
    assert.equal(events.length, dates.length);
    events.forEach((event, i) => {
      const lines = event.split("\r\n");
      for (const field of ["SUMMARY:" + session.short_name, "LOCATION:" + link, "URL:" + link,
        "UID:" + code + "-" + dates[i].session_date + "@join.bookmoreshowings.com",
        "DTSTART:" + starts[index + i], "BEGIN:VALARM", "TRIGGER:-PT15M", "END:VALARM", "END:VEVENT"]) {
        assert.ok(lines.includes(field), field);
      }
      assert.ok(lines.some(line => line.startsWith("DESCRIPTION:") && line.includes(link)));
    });
    assert.match(flat, /DTEND:20270317T010000Z/);
  }
  assert.equal(isProvider("__proto__"), false);
});

test("calendar counts group by Eastern day, exclude other sources, and keep each provider separate", () => {
  const at = "2027-07-09T03:59:59Z";
  assert.deepEqual(dailyCalendarCounts([{ at, src: "google" }, { at, src: "apple" }, { at, src: "other" },
    { at: "2027-07-09T04:00:00Z", src: "ics" }]), [
    ["2027-07-09", { google: 0, outlook: 0, apple: 0, ics: 1 }],
    ["2027-07-08", { google: 1, outlook: 0, apple: 1, ics: 0 }],
  ]);
});

test("recorded invites still request an RSVP-free 75 minute entry at the room link", () => {
  const file = calendarInvite({ token: code, first_name: "Fixture", email: null }, { title: "Recorded", host_name: "Host" },
    { date: session.session_date, start: new Date(session.starts_at), end: new Date(session.ends_at) },
    "https://watch.bookmoreshowings.com/j/" + code, "fixture@example.invalid");
  assert.match(file, /METHOD:REQUEST/);
  assert.match(file, /DTEND:20270709T001500Z/);
  assert.ok(file.includes("LOCATION:https://watch.bookmoreshowings.com/j/" + code));
});
