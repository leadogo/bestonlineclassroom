import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { calendarFile, challengeCalendar, deviceCalendar, nextCalendarSession, dailyCalendarCounts, isProvider, nextCalendarUrl } from "./live-calendar.ts";
import { calendarInvite } from "./ics.ts";

const session = {
  session_date: "2027-07-08", short_name: "AI Appointments LIVE Training",
  starts_at: "2027-07-08T23:00:00Z", ends_at: "2027-07-09T01:00:00Z",
};
const code = "abcdefghjkmn";
const link = "https://join.bookmoreshowings.com/" + code;

test("Apple devices use the native calendar, everything else uses Google", () => {
  for (const userAgent of ["iPhone", "iPad", "Macintosh", "Mac OS X"]) assert.equal(deviceCalendar(userAgent), "apple");
  for (const userAgent of ["Android", "Windows NT", "Linux", ""]) assert.equal(deviceCalendar(userAgent), "google");
  assert.equal(isProvider("__proto__"), false);
});

test("calendar follows the scheduled end across EST, a shorter reseat and EDT", async () => {
  const dates = [
    ["2027-01-05", "2027-01-06T00:00:00Z", "2027-01-06T02:00:00Z", "20270106T000000Z", "20270106T020000Z"],
    ["2027-01-19", "2027-01-20T00:00:00Z", "2027-01-20T01:40:00Z", "20270120T000000Z", "20270120T014000Z"],
    ["2027-03-16", "2027-03-16T23:00:00Z", "2027-03-17T01:00:00Z", "20270316T230000Z", "20270317T010000Z"],
  ];
  const schedule = dates.map(([session_date, starts_at, ends_at]) => ({ session_date, starts_at, ends_at }));
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async url => {
    const q = new URL(String(url)).searchParams;
    assert.equal(q.get("event_id"), "eq.live");
    assert.equal(q.get("order"), "starts_at.asc,session_date.asc");
    assert.equal(q.get("limit"), "1");
    assert.match(q.get("session_date")!, /^gte\./);
    const floor = q.get("session_date")!.slice(4);
    assert.equal(q.has("starts_at"), false);
    assert.equal(q.get("select"), "session_date,starts_at,ends_at");
    const now = Date.parse(q.get("ends_at")!.slice(3));
    return Response.json(schedule.filter(s => s.session_date >= floor && Date.parse(s.ends_at) > now).slice(0, 1));
  } } });
  const seat = { event_id: "live", session_date: "2027-01-05" };
  const reseated = await nextCalendarSession(db, { ...seat, session_date: "2027-01-19" }, new Date("2026-12-28"));
  assert.deepEqual(reseated, schedule[1]);
  assert.deepEqual(await nextCalendarSession(db, seat, new Date("2026-12-28")), schedule[0]);
  for (const [index, sessionDate] of schedule.entries()) {
    const at = (ms: number) => nextCalendarSession(db, seat, new Date(ms));
    assert.deepEqual(await at(Date.parse(sessionDate.starts_at)), sessionDate);
    const endMs = Date.parse(sessionDate.ends_at);
    const next = await at(endMs - 1);
    assert.deepEqual(next, sessionDate);
    assert.deepEqual(await at(endMs), schedule[index + 1] ?? null);
    const [, , , start, end] = dates[index];
    const file = calendarFile(next, session.short_name, code);
    for (const line of file.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
    const flat = file.replace(/\r\n /g, "");
    assert.equal(flat.match(/BEGIN:VEVENT/g)?.length, 1);
    assert.equal(flat.match(/END:VEVENT/g)?.length, 1);
    assert.doesNotMatch(flat, /RRULE|ATTENDEE|ORGANIZER|zoom\.us|METHOD:/);
    const description = "Your private link to join the training: " + link;
    for (const field of ["SUMMARY:" + session.short_name, "LOCATION:" + link, "URL:" + link,
      "UID:" + code + "-" + next.session_date + "@join.bookmoreshowings.com", "DESCRIPTION:" + description,
      "DTSTART:" + start, "DTEND:" + end, "BEGIN:VALARM", "TRIGGER:-PT15M", "END:VALARM"]) {
      assert.ok(flat.split("\r\n").includes(field), field);
    }
    const google = new URL(nextCalendarUrl(next, session.short_name, code, "google")).searchParams;
    assert.equal(google.get("dates"), start + "/" + end);
    assert.equal(google.get("details"), description);
    assert.equal(google.get("location"), link);
    const outlook = new URL(nextCalendarUrl(next, session.short_name, code, "outlook")).searchParams;
    assert.equal(Date.parse(outlook.get("startdt")!), Date.parse(next.starts_at));
    assert.equal(Date.parse(outlook.get("enddt")!), endMs);
    assert.equal(outlook.get("body"), description);
    assert.equal(outlook.get("location"), link);
  }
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

test("Vacation nights stay excluded when directory sync is off", async () => {
  process.env.live_directory_enabled = "1";
  try {
    const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async url => {
      const q = new URL(String(url)).searchParams;
      assert.equal(q.get("status"), "neq.Vacation");
      return Response.json([session]);
    } } });
    const read = () => nextCalendarSession(db, { event_id: "live", session_date: "2027-01-05" }, new Date("2027-01-01"));
    const next = await read();
    process.env.live_directory_enabled = "0";
    assert.deepEqual(await read(), next);
    assert.ok(next);
    assert.equal(calendarFile(next, session.short_name, code).match(/BEGIN:VEVENT/g)?.length, 1);
  } finally { delete process.env.live_directory_enabled; }
});

test("Challenge ICS ends Day 1 at 9 and Day 2 at 8:30 Eastern in EST and EDT", () => {
  for (const [seat_date, starts_at, ends_at, day2_start, day2_end, expected] of [
    ["2027-01-11", "2027-01-12T00:00Z", "2027-01-12T02:00Z", "2027-01-13T00:00Z", "2027-01-13T01:30Z",
      "20270112T000000Z 20270112T020000Z 20270113T000000Z 20270113T013000Z"],
    ["2027-03-22", "2027-03-22T23:00Z", "2027-03-23T01:00Z", "2027-03-23T23:00Z", "2027-03-24T00:30Z",
      "20270322T230000Z 20270323T010000Z 20270323T230000Z 20270324T003000Z"],
  ]) {
    const file = challengeCalendar({ event_id: "challenge", title: "Challenge", short_name: "Challenge",
      seat_date, starts_at, ends_at, day2_start, day2_end }, code);
    assert.match(file, /SUMMARY:AI Realtor Challenge • Day 1 • AI Appointments/);
    assert.match(file, /SUMMARY:AI Realtor Challenge • Day 2 • AI Day/);
    assert.deepEqual([...file.matchAll(/^DT(?:START|END):([0-9TZ]+)/gm)].map(m => m[1]), expected.split(" "));
  }
});
