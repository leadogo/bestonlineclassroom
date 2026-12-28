import test from "node:test";
import assert from "node:assert/strict";
import { calendarEntry, dailyCalendarCounts, isProvider } from "./live-calendar.ts";
import { calendarInvite } from "./ics.ts";

const session = {
  session_date: "2027-07-08", short_name: "AI Appointments LIVE Training",
  starts_at: "2027-07-08T23:00:00Z", ends_at: "2027-07-09T01:00:00Z",
};
const code = "abcdefghjkmn";
const link = "https://join.bookmoreshowings.com/" + code;

test("calendar buttons use the exact moved session and a branded link in both fields", () => {
  for (const provider of ["google", "outlook"] as const) {
    const url = new URL(calendarEntry(session, code, provider).location!);
    const google = provider === "google";
    assert.equal(url.origin, google ? "https://calendar.google.com" : "https://outlook.office.com");
    const q = url.searchParams;
    assert.equal(q.get(google ? "text" : "subject"), session.short_name);
    assert.equal(q.get("location"), link);
    assert.ok(q.get(google ? "details" : "body")?.includes(link));
    if (google) assert.equal(q.get("dates"), "20270708T230000Z/20270709T010000Z");
    else {
      assert.equal(Date.parse(q.get("startdt")!), Date.parse(session.starts_at));
      assert.equal(Date.parse(q.get("enddt")!), Date.parse(session.ends_at));
    }
  }
  assert.equal(isProvider("__proto__"), false);
});

test("standalone Apple and ICS files have one event, a stable UID and a 15 minute alarm", () => {
  for (const provider of ["apple", "ics"] as const) {
    const file = calendarEntry(session, code, provider).file!;
    for (const line of file.split("\r\n")) assert.ok(Buffer.byteLength(line) <= 75);
    const lines = file.replace(/\r\n /g, "").split("\r\n");
    assert.equal(lines.filter(line => line === "BEGIN:VEVENT").length, 1);
    for (const field of ["SUMMARY:" + session.short_name, "LOCATION:" + link,
      "UID:" + code + "-2027-07-08@join.bookmoreshowings.com", "DTSTART:20270708T230000Z",
      "DTEND:20270709T010000Z", "BEGIN:VALARM", "TRIGGER:-PT15M", "END:VALARM"]) assert.ok(lines.includes(field));
    assert.ok(lines.some(line => line.startsWith("DESCRIPTION:") && line.includes(link)));
    assert.doesNotMatch(file, /RRULE|ATTENDEE|ORGANIZER|zoom\.us|METHOD:/);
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
