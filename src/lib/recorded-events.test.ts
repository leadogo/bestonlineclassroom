import { test } from "node:test";
import assert from "node:assert/strict";
import type { Registrant } from "./attendees.ts";
import { scheduledRoomEvent, type EventRow } from "./events.ts";
import { emailVars } from "./mailer.ts";
import { replayUrl } from "./registrants.ts";
import { buildRoom } from "./room-props.ts";

const event = {
  slug: "kai-r", days: [], timezone: "America/New_York", start_time: "19:00", video_seconds: 5919,
  cta_at_seconds: 3711, cta_href: "https://fixture.invalid/katherine/checkout?src=encore", host_name: "William", end_url: "https://fixture.invalid/expired",
} as unknown as EventRow;
const reg = { token: "abcdefghjkmn", session_date: "2027-01-07", email: "fixture@example.invalid" } as Registrant;
const now = new Date("2027-01-08T00:05:00Z");

test("empty days block the encore even during showtime, except authorized previews", () => {
  assert.equal(scheduledRoomEvent(event), false);
  assert.equal(scheduledRoomEvent({ ...event, slug: "ailg-r" }), true);
  assert.equal(scheduledRoomEvent({ ...event, days: [4] }), true);
  assert.equal(buildRoom(event, reg, { at: "0" }, now).kind, "ended");
  const preview = buildRoom(event, reg, { at: "3711" }, now, { team: true });
  assert.equal(preview.kind, "room");
  assert.equal(preview.props.preview, true);
  assert.equal(preview.props.startsAt, now.getTime() - 3711000);
  assert.equal(preview.props.cta?.href, `${event.cta_href}&session_start=${preview.props.startsAt}`);
});

test("kai-r checkout uses the scheduled start in milliseconds even for a late arrival", () => {
  const sessionStart = Date.parse("2027-01-08T00:00:00Z");
  const incoming = { src: "live", session_start: "99", utm_source: "ad" };
  const room = buildRoom({ ...event, days: [4] }, reg, incoming, now);
  assert.equal(room.kind, "room");
  assert.equal(room.props.startsAt, sessionStart);
  assert.equal(room.props.cta?.href, `${event.cta_href}&session_start=${sessionStart}`);

  const other = buildRoom({ ...event, slug: "ailg-r", cta_href: "https://fixture.invalid/book" }, reg, incoming, now);
  assert.equal(other.kind, "room");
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
