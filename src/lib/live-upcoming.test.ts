import assert from "node:assert/strict";
import test from "node:test";
import { upcomingEvents } from "./live-upcoming.ts";

const night = (slug: string, day: number, session: string | null = null, status = "On") => ({
  event: { slug }, session, status, session_date: `2027-01-${day}`,
  starts_at: `2027-01-${day + 1}T00:00:00Z`, ends_at: `2027-01-${day + 1}T02:00:00Z`,
});
const first = night("challenge", 11, "d1"), second = night("challenge", 12, "d2");
const gap = Date.parse("2027-01-11T21:00:00-05:00");

test("bio feed keeps the current pair until Day 2 starts and only advertises open events", () => {
  const rows = [first, second, night("kai-live", 13, null, "Vacation"), night("ailg-l", 14, null, "Skipped"),
    night("kai-live", 15, null, "Moved"), night("other", 16)];
  const events = upcomingEvents(rows, gap);
  assert.deepEqual(events.map(e => e.event), ["challenge", "kai-live"]);
  assert.equal(events[0].day2_start_iso, "2027-01-13T00:00:00.000Z");
  assert.deepEqual(upcomingEvents(rows, Date.parse(second.starts_at)), events.slice(1));
  assert.deepEqual(upcomingEvents(rows, Date.parse(rows[4].starts_at)), []);
});

test("a closed, missing, or mismatched Challenge night closes the pair", () => {
  for (const rows of [[first], [second], [first, { ...second, status: "Vacation" }],
    [{ ...first, status: "Skipped" }, second], [first, night("challenge", 26, "d2")]]) {
    assert.deepEqual(upcomingEvents(rows, gap), []);
  }
});
