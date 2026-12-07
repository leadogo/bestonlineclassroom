import { test } from "node:test";
import assert from "node:assert/strict";
import { easternDay } from "./sale-stats.ts";

test("the Eastern day: midnight to midnight ET in UTC, across DST", () => {
  const d = easternDay(new Date("2026-12-08T03:30:00Z")); // 10:30 PM ET Dec 7 (EST, UTC-5)
  assert.deepEqual([d.day, d.start.toISOString(), d.end.toISOString()], ["2026-12-07", "2026-12-07T05:00:00.000Z", "2026-12-08T05:00:00.000Z"]);
  const s = easternDay(new Date("2026-07-01T12:00:00Z")); // EDT, UTC-4
  assert.deepEqual([s.day, s.start.toISOString()], ["2026-07-01", "2026-07-01T04:00:00.000Z"]);
});
