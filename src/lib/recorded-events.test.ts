import { test } from "node:test";
import assert from "node:assert/strict";
import type { Registrant } from "./attendees.ts";
import { allowsRecordedOutreach, roomEvent, type EventRow } from "./events.ts";
import { emailVars } from "./mailer.ts";
import { replayUrl } from "./registrants.ts";
import { kaitlynLinkLine } from "./prompts.ts";
import { splitBody } from "./chat.ts";
import { arrivalCopy, chatLink } from "./recorded-events.ts";
import { buildRoom } from "./room-props.ts";

const checkout = "https://thefuturerealestateagent.com/katherine/checkout?src=encore";
const event = {
  slug: "kai-r", days: [], timezone: "America/New_York", start_time: "19:00", video_seconds: 5919,
  cta_at_seconds: 3711, cta_href: "https://fixture.invalid/katherine/checkout?src=encore", host_name: "William", end_url: "https://fixture.invalid/expired",
} as unknown as EventRow;
const reg = { token: "abcdefghjkmn", session_date: "2027-01-07", email: "fixture@example.invalid" } as Registrant;
const now = new Date("2027-01-08T00:05:00Z");

test("existing empty-day encores open normally while outreach and forced seek stay restricted", () => {
  assert.equal(roomEvent(event), true);
  assert.equal(allowsRecordedOutreach(event), false);
  assert.equal(allowsRecordedOutreach({ ...event, slug: "ailg-r" }), true);
  const scheduled = { ...event, days: [4] };
  assert.equal(allowsRecordedOutreach(scheduled), false);
  const normal = buildRoom(event, reg, { at: "3711" }, now);
  assert.equal(normal.kind, "room");
  assert.ok(!normal.props.preview);
  assert.equal(normal.props.startsAt, Date.parse("2027-01-08T00:00:00Z"));
  const preview = buildRoom(event, reg, { at: "3711" }, now, { team: true });
  assert.equal(preview.kind, "room");
  assert.equal(preview.props.preview, true);
  assert.equal(preview.props.startsAt, now.getTime() - 3711000);
  assert.equal(preview.props.cta?.href, `${checkout}&session_start=${preview.props.startsAt}`);
});

test("kai-r follows the shared recorded holiday dates and stays excluded from outreach", () => {
  for (const date of ["2026-12-25", "2026-12-31", "2027-01-01"]) {
    const room = buildRoom(event, { ...reg, session_date: date }, {}, new Date(date + "T19:05:00-05:00"));
    assert.equal(room.kind, date === "2026-12-25" ? "holiday" : "room");
    if (room.kind === "room") assert.equal(room.props.state, "live");
    assert.equal(allowsRecordedOutreach(event), false);
  }
});

test("kai-r checkout uses the scheduled start in milliseconds even for a late arrival", () => {
  const sessionStart = Date.parse("2027-01-08T00:00:00Z");
  const incoming = { src: "live", session_start: "99", utm_source: "ad" };
  const room = buildRoom({ ...event, days: [4] }, reg, incoming, now);
  assert.equal(room.kind, "room");
  assert.equal(room.props.startsAt, sessionStart);
  const expected = `${checkout}&session_start=${sessionStart}`;
  assert.equal(room.props.cta?.href, expected);
  assert.equal(room.props.endUrl, expected);
  const ended = buildRoom(event, reg, incoming, new Date(sessionStart + 5919000));
  assert.deepEqual(ended, { kind: "ended", to: expected });

  const other = buildRoom({ ...event, slug: "ailg-r", cta_href: "https://fixture.invalid/book" }, reg, incoming, now);
  assert.equal(other.kind, "room");
  assert.ok(other.props.endUrl.startsWith(event.end_url + "?"));
  const booking = new URL(other.props.cta!.href);
  assert.equal(booking.searchParams.has("session_start"), false);
  assert.equal(booking.searchParams.get("iclosedEmail"), reg.email);
});

test("no encore replay link in registration or either mail variable, AILG replay unchanged", () => {
  for (const slug of ["kai-r", "ailg-r"]) {
    const vars = emailVars({ id: "r", first_name: "Alex", email: reg.email!, token: reg.token },
      { ...event, slug }, { start: now, end: now, date: reg.session_date });
    const expected = slug === "kai-r" ? "" : replayUrl(reg.token);
    assert.equal(replayUrl(reg.token, undefined, slug), expected);
    assert.equal(vars.replay_link, expected);
    assert.equal(vars.replay_url, expected);
  }
});

test("timed chat, moderator links and late entry agree with the recording clock", () => {
  const start = new Date("2027-01-08T00:00:00Z");
  const expected = `${checkout}&session_start=${start.getTime()}`;
  const person = { first_name: "Ada", registrant_id: "fixture" };
  assert.equal(arrivalCopy(event.slug), "join the recording in progress");
  assert.equal(chatLink(event, start), expected);
  assert.equal(chatLink(event, start, person), expected);
  const line = kaitlynLinkLine(event, reg.session_date)!;
  assert.equal(splitBody(line, [], true).find(p => p.kind === "link")?.text, expected);
  assert.equal(kaitlynLinkLine(event, "invalid"), null);
  assert.equal(kaitlynLinkLine({ ...event, cta_href: null }, reg.session_date), null);
  const other = { ...event, slug: "ailg-r", cta_href: "https://fixture.invalid/book" };
  assert.equal(arrivalCopy(other.slug), "join at the live minute");
  assert.equal(chatLink(other, start, person), other.cta_href + "?src=chat&iclosedName=Ada&rid=fixture");
  assert.ok(kaitlynLinkLine(other, reg.session_date)?.endsWith(other.cta_href + "?src=chat"));
});

test("kai-r uses the same sheet off days as the recorded room", () => {
  const offDays = ["2027-12-24", "2027-12-25"];
  for (const date of [...offDays, "2027-12-31"]) {
    const room = buildRoom(event, { ...reg, session_date: date }, {}, new Date(date + "T19:05:00-05:00"), { offDays });
    assert.equal(room.kind, offDays.includes(date) ? "holiday" : "room");
    if (room.kind === "holiday") assert.equal(room.next.date, "2027-12-26");
  }
});
