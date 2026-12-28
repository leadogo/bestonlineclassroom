import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { calendarFile, calendarSessions, dailyCalendarCounts, isProvider, nextCalendarUrl } from "./live-calendar.ts";
import { calendarInvite } from "./ics.ts";

const session = {
  session_date: "2027-07-08", short_name: "AI Appointments LIVE Training",
  starts_at: "2027-07-08T23:00:00Z", ends_at: "2027-07-09T01:00:00Z",
};
const code = "abcdefghjkmn";
const link = "https://join.bookmoreshowings.com/" + code;

test("phone links add only the next date and include the full calendar in the details", () => {
  for (const provider of ["google", "outlook"] as const) {
    const url = new URL(nextCalendarUrl(session, session.short_name, code, provider));
    const google = provider === "google";
    assert.equal(url.origin, google ? "https://calendar.google.com" : "https://outlook.office.com");
    const q = url.searchParams;
    assert.equal(q.get(google ? "text" : "subject"), session.short_name);
    assert.equal(q.get("location"), link);
    assert.equal(q.get(google ? "details" : "body"),
      `Your private link to join the training: ${link}\n\nAll AILG Live dates: https://join.bookmoreshowings.com/calendar/${code}/ics`);
    if (google) assert.equal(q.get("dates"), "20270708T230000Z/20270709T010000Z");
    else {
      assert.equal(Date.parse(q.get("startdt")!), Date.parse(session.starts_at));
      assert.equal(Date.parse(q.get("enddt")!), Date.parse(session.ends_at));
    }
    assert.doesNotMatch(url.href, /zoom\.us/);
  }
});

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
    assert.match(q.get("session_date")!, /^gte\./);
    const floor = q.get("session_date")!.slice(4);
    const from = Number(q.get("offset"));
    const cutoff = Date.parse(q.get("starts_at")!.slice(3));
    return Response.json(schedule.filter(s => s.session_date >= floor && Date.parse(s.starts_at) > cutoff).slice(from, from + 2));
  } } });
  const seat = { event_id: "live", session_date: "2027-01-05" };
  const later = await calendarSessions(db, { ...seat, session_date: "2027-02-02" }, new Date("2026-12-28"));
  assert.deepEqual(later, schedule.slice(2));
  const starts = ["20270106T000000Z", "20270120T000000Z", "20270203T000000Z", "20270217T000000Z", "20270316T230000Z"];
  for (const [index, now] of ["2026-12-28T00:00:00Z", ...schedule.map(s => s.starts_at)].entries()) {
    const dates = await calendarSessions(db, seat, new Date(now));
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

test("a Vacation night is excluded before paging the all-dates file", async () => {
  process.env.live_directory_enabled = "1";
  try {
    const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async url => {
      const q = new URL(String(url)).searchParams;
      assert.equal(q.get("status"), "neq.Vacation");
      return Response.json(q.get("offset") === "0" ? [session] : []);
    } } });
    const read = () => calendarSessions(db, { event_id: "live", session_date: "2027-01-05" }, new Date("2027-01-01"));
    const dates = await read();
    process.env.live_directory_enabled = "0";
    assert.deepEqual(await read(), dates);
    assert.equal(calendarFile(dates, session.short_name, code).match(/BEGIN:VEVENT/g)?.length, 1);
  } finally { delete process.env.live_directory_enabled; }
});
