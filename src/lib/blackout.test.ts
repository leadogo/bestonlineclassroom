// Register and video blackout checks that the routes share. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { AILG_R, liveVideoAllowed, signupSession } from "./daily-schedule.ts";
import { zoned } from "./tz.ts";

const at = (y: number, m: number, d: number, h: number, min = 0) => zoned(y, m, d, h, min, AILG_R.timezone);

test("register/purchase: a submitted blackout session_date is invalid and rolls to nextSession", () => {
  assert.equal(signupSession(AILG_R, "2026-12-24", at(2026, 12, 22, 10)).date, "2026-12-22");
  assert.equal(signupSession(AILG_R, "2026-12-24", at(2026, 12, 23, 19)).date, "2026-12-26");
  assert.equal(signupSession(AILG_R, "2026-12-25", at(2026, 12, 25, 11)).date, "2026-12-26");
});

test("video: live requests are rejected on blackout dates; kind=replay is allowed", () => {
  for (const day of [
    [2026, 12, 24],
    [2026, 12, 25],
  ] as const) {
    const noon = at(day[0], day[1], day[2], 12);
    assert.equal(liveVideoAllowed(noon), false, `${day.join("-")} live`);
    assert.equal(liveVideoAllowed(noon, "replay"), true, `${day.join("-")} replay`);
  }
  assert.equal(liveVideoAllowed(at(2026, 12, 26, 19, 30)), true);
});

test("register and guest seats keep New Year dates and video plays both nights", () => {
  for (const date of ["2026-12-31", "2027-01-01"]) {
    assert.equal(signupSession(AILG_R, date, at(2026, 12, 30, 10)).date, date);
    const now = new Date(date + "T19:30:00-05:00");
    assert.equal(liveVideoAllowed(now), true);
    assert.equal(liveVideoAllowed(now, "live"), true);
  }
});
