import { test } from "node:test";
import assert from "node:assert/strict";
import { insightsNext, scoreboard, scoreboardRedirect, tagFor, windowDays, windowOf } from "./ad-scoreboard.ts";

const at = (day: string, hhmm = "18:00") => new Date(`${day}T${hhmm}:00Z`).toISOString(); // 18:00Z is noon in Edmonton

test("tags on cost per booked call", () => {
  assert.equal(tagFor(3000, 2), "scale"); // 1,500 exactly
  assert.equal(tagFor(3000, 3), "scale");
  assert.equal(tagFor(3660, 2), "hold"); // 1,830 exactly
  assert.equal(tagFor(3700, 2), "kill");
  assert.equal(tagFor(1500, 0), "kill"); // $1,500+ with nothing booked
  assert.equal(tagFor(1499, 0), null); // too early to call
  assert.equal(tagFor(0, 3), null); // organic: no spend, no tag
  assert.equal(tagFor(null, 3), null); // Meta not read
});

test("rows: dedupe, cancelled bookings, unknown utm, spend summed by name", () => {
  const rows = scoreboard({
    since: "2026-12-02",
    spend: [
      { ad: "RANDOM1", spend: 2000 },
      { ad: "RANDOM1", spend: 1000 }, // same name, second Meta ad
      { ad: "A6", spend: 1600 }, // spend, nobody booked
      { ad: "QUIET", spend: 50 }, // spend, no sign-ups
    ],
    registrants: [
      { id: "r1", email_hash: "e1", ad: "RANDOM1", created_at: at("2026-12-02") },
      { id: "r1b", email_hash: "e1", ad: "A6", created_at: at("2026-12-03") }, // same person later: still RANDOM1's, and their booking counts
      { id: "r2", email_hash: "e2", ad: "RANDOM1", created_at: at("2026-12-03") },
      { id: "r3", email_hash: "e3", ad: "A6", created_at: at("2026-12-03") },
      { id: "r4", email_hash: "e4", ad: null, created_at: at("2026-12-04") },
      { id: "r5", email_hash: "e5", ad: "", created_at: at("2026-12-04") },
      { id: "r6", email_hash: "e6", ad: "RANDOM1", created_at: at("2026-12-01") }, // before the window
      { id: "r7", email_hash: "e7", ad: "RANDOM1", created_at: at("2026-12-02", "03:00") }, // 9 PM Dec 1 in Edmonton: outside
    ],
    bookings: [
      { registrant_id: "r1b", status: "booked" },
      { registrant_id: "r1", status: "booked" }, // the same person twice: one booked call
      { registrant_id: "r2", status: "Cancelled" },
      { registrant_id: "r3", status: "canceled" },
      { registrant_id: "r4", status: null },
      { registrant_id: "r6", status: "booked" },
      { registrant_id: null, status: "booked" },
    ],
  });
  assert.deepEqual(rows.map((r) => r.ad), ["RANDOM1", "A6", "QUIET", "(none)"]);
  const by = Object.fromEntries(rows.map((r) => [r.ad, r]));
  assert.deepEqual(by.RANDOM1, { ad: "RANDOM1", spend: 3000, optins: 2, booked: 1, bookPct: 0.5, perOptin: 1500, perBooked: 3000, tag: "kill" });
  assert.deepEqual(by.A6, { ad: "A6", spend: 1600, optins: 1, booked: 0, bookPct: 0, perOptin: 1600, perBooked: null, tag: "kill" });
  assert.deepEqual(by.QUIET, { ad: "QUIET", spend: 50, optins: 0, booked: 0, bookPct: null, perOptin: null, perBooked: null, tag: null });
  assert.deepEqual(by["(none)"], { ad: "(none)", spend: 0, optins: 2, booked: 1, bookPct: 0.5, perOptin: 0, perBooked: null, tag: null });
});

test("without Meta spend, counts stay and costs and tags are empty", () => {
  const [r] = scoreboard({ since: "2026-12-01", spend: null, registrants: [{ id: "a", email_hash: "x", ad: "RANDOM1", created_at: at("2026-12-02") }], bookings: [{ registrant_id: "a", status: "booked" }] });
  assert.deepEqual(r, { ad: "RANDOM1", spend: null, optins: 1, booked: 1, bookPct: 1, perOptin: null, perBooked: null, tag: null });
});

test("windows end today in Edmonton", () => {
  const now = Date.parse("2026-12-05T04:00:00Z"); // 9 PM Dec 4 in Edmonton
  assert.deepEqual(windowDays("72h", now), { since: "2026-12-02", until: "2026-12-04" });
  assert.deepEqual(windowDays("7d", now), { since: "2026-11-28", until: "2026-12-04" });
  assert.equal(windowDays("30d", now).since, "2026-11-05");
  // 11:30 PM Nov 1 in New York, the night the clocks fall back: still Oct 30 – Nov 1. (New York, not Edmonton:
  // newer tz data may keep Alberta on daylight time, and CI and Vercel may not share our tz data.)
  assert.deepEqual(windowDays("72h", Date.parse("2026-11-02T04:30:00Z"), "America/New_York"), { since: "2026-10-30", until: "2026-11-01" });
});

test("admins only; the window falls back to 72h", () => {
  assert.equal(scoreboardRedirect({ role: "admin" }), null);
  assert.equal(scoreboardRedirect({ role: "moderator" }), "/admin");
  assert.equal(scoreboardRedirect(null), "/login");
  assert.equal(windowOf("7d"), "7d");
  assert.equal(windowOf("30d"), "30d");
  assert.equal(windowOf("toString"), "72h");
  assert.equal(windowOf(undefined), "72h");
});

test("Meta paging is only followed back to the same insights read", () => {
  const path = "/v21.0/act_1/insights";
  const ok = "https://graph.facebook.com/v21.0/act_1/insights?access_token=t&after=abc";
  assert.equal(insightsNext(ok, path), ok);
  assert.equal(insightsNext(undefined, path), null);
  assert.equal(insightsNext("https://evil.example/v21.0/act_1/insights?access_token=t", path), null);
  assert.equal(insightsNext("https://graph.facebook.com/v21.0/act_1/ads?access_token=t", path), null);
  assert.equal(insightsNext(`${ok}&method=post`, path), null);
  assert.equal(insightsNext("http://graph.facebook.com/v21.0/act_1/insights", path), null);
  assert.equal(insightsNext("not a url", path), null);
});
