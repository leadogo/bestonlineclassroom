import { test } from "node:test";
import assert from "node:assert/strict";
import { replayWindow } from "./live-replay.ts";

test("Jan 5 AILG Live opens at session end and closes Jan 7 at 7 PM Eastern", () => {
  const session = { starts_at: "2027-01-05T19:00:00-05:00", ends_at: "2027-01-05T21:00:00-05:00", recording_url: "https://fixture.invalid/live.mp4" };
  const end = Date.parse(session.ends_at);
  const expiresAt = Date.parse("2027-01-07T19:00:00-05:00");
  assert.equal(replayWindow(session, end - 1000)?.state, "early");
  assert.equal(replayWindow({ ...session, recording_url: null }, end)?.state, "processing");
  for (const now of [end, expiresAt - 1000]) {
    assert.deepEqual(replayWindow(session, now), { state: "open", expiresAt, url: session.recording_url });
  }
  for (const now of [expiresAt, expiresAt + 1000]) assert.deepEqual(replayWindow(session, now), { state: "expired" });
  assert.equal(replayWindow({ ...session, starts_at: "" }, end), null);
});
