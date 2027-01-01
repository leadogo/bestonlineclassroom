import assert from "node:assert/strict";
import test from "node:test";
import { noticeIssues, renderNotice, type Notice } from "./slack.ts";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture", CRON_SECRET: "fixture",
  ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture",
  BMS_OPS_URL: "https://bridge.invalid", LARRY_BRIDGE_SECRET: "fixture",
});
const { attendanceReview, pitchTime } = await import("./attendance-review.ts");
const { GET } = await import("../app/api/cron/zoom-attendance/route.ts");

const seats = Array.from({ length: 6 }, (_, i) => ({
  id: "seat-" + i, email: i + "@example.invalid", zoom_registrant_id: "z" + i, source: "site", blocked_at: null,
}));
const time = (s: number) => new Date(Date.parse("2027-01-06T00:00:00Z") + s * 1000).toISOString();
const visit = (id: string, start: number, end: number) => ({ registrant_id: id, join_time: time(start), leave_time: time(end) });

test("the last exit decides the outcome, while merged visits measure time without gaps", () => {
  const review = attendanceReview(seats, [
    visit("z0", 0, 899), visit("z1", 0, 900), visit("z2", 0, 2699), visit("z3", 0, 2700),
    visit("z4", 2400, 3000), visit("z4", 120, 600), visit("z4", 0, 300), visit("z4", 0, 300),
    { ...visit("z5", 0, 400), status: "in_waiting_room" },
    visit("unknown", 10, 400), visit("unknown", 600, 900),
  ], [{ registrant_id: "seat-0" }, { registrant_id: "seat-0" }, { registrant_id: null }], Date.parse(time(2700)));
  assert.deepEqual(review.counts, { registered: 6, joined: 5, attended: 2, leftEarly: 3, noShow: 1, held: 0, unmatched: 1, booked: 1 });
  assert.deepEqual(review.rows.map(r => [r.seconds, r.attended, r.left_early, r.no_show]), [
    [899, false, true, false], [900, false, true, false], [2699, false, true, false],
    [2700, true, false, false], [1200, true, false, false], [0, false, false, true],
  ]);
  assert.equal(review.rows[4].intervals.length, 2);
  assert.doesNotMatch(JSON.stringify(review), /@|unknown|z4/);
});

test("the 65-minute pitch includes equality and late arrivals, independent of total minutes", () => {
  const session = { event_id: "live", session_date: "2027-01-05", starts_at: time(0),
    kaitlyn_bot_id: null, zoom_starts_at: time(60), event: { slug: "ailg-l", pitch_at_seconds: 3900 } };
  assert.equal(pitchTime(session, null), Date.parse(time(3960)));
  assert.equal(pitchTime(session, time(3600)), Date.parse(time(3600)));
  assert.throws(() => pitchTime(session, "invalid"));
  const pitch = pitchTime({ ...session, zoom_starts_at: null }, null);
  const visits = [visit("z0", 0, 3000), visit("z1", 0, 3899.999), visit("z2", 0, 3900),
    visit("z3", 0, 3900.001), visit("z4", 4000, 4010)];
  const review = attendanceReview(seats, visits, [], pitch);
  assert.deepEqual(review.rows.map(r => [r.attended, r.left_early, r.no_show]), [
    [false, true, false], [false, true, false], [true, false, false],
    [true, false, false], [true, false, false], [false, false, true],
  ]);
  const noPitch = attendanceReview(seats, visits, [], null);
  assert.equal(noPitch.counts.attended, 5);
  assert.equal(noPitch.counts.leftEarly, 0);
});

test("normalized email fallback, conflict holds, test and blocked exclusions, incomplete reports", () => {
  const review = attendanceReview([...seats.slice(0, 4), { ...seats[4], source: "test" }, { ...seats[5], blocked_at: time(0) }], [
    { ...visit("missing", 0, 900), user_email: " 0@EXAMPLE.INVALID " },
    { ...visit("z1", 0, 420), user_email: seats[2].email },
    { ...visit("z3", 0, 420), user_email: "other@example.invalid" },
    visit("z4", 0, 600), visit("z5", 0, 600),
  ], []);
  assert.equal(review.rows[0].attended, true);
  assert.equal(review.rows.length, 4);
  assert.equal(review.counts.noShow, 0);
  assert.equal(review.counts.unmatched, 2);
  assert.equal(review.counts.held, 3);
  const { registered, joined, noShow, held } = review.counts;
  assert.equal(registered, joined + noShow + held);
  assert.ok(review.rows.slice(1).every(r => r.unresolved && !r.attended && !r.left_early));
  for (const bad of [[], [visit("stranger", 0, 100)], [visit("z1", 300, 0)], [visit("z0", 0, 1), { registrant_id: "z2" }]]) {
    assert.throws(() => attendanceReview(seats, bad, []));
  }
});

test("zero-length visits require another positive match before assigning no-shows", () => {
  const zero = visit("z0", 60, 60);
  assert.throws(() => attendanceReview(seats, [zero, visit("z1", 5, 5), visit("stranger", 0, 600)], []), /No matched visits/);
  const review = attendanceReview(seats, [zero, visit("z1", 0, 3000)], []);
  assert.equal(review.counts.joined, 1);
  assert.equal(review.counts.noShow, seats.length - 1);
  assert.equal(review.rows[0].no_show, true);
  assert.equal(review.counts.leftEarly, 0);
  assert.deepEqual(review.rows[0].intervals, []);
  assert.equal(attendanceReview(seats, [zero, visit("z0", 100, 110)], []).rows[0].intervals.length, 1);
});

const call = (secret = "fixture") => GET(new Request("https://classroom.invalid/api/cron/zoom-attendance", {
  headers: { authorization: "Bearer " + secret },
}));

function fixture(press: string | null = null, post: string | null = null) {
  process.env.zoom_attendance_enabled = "1";
  const job = { event_id: "live", slug: "ailg-l", session_date: "2027-01-05", webinar: "123", occurrence: "occ",
    attempt: 1 as number | null, lease: time(9000), review: null as ReturnType<typeof attendanceReview> | null, feed_seen: false, notified_at: null };
  const state = { job, failPost: false, notices: [] as Notice[], requests: [] as string[], partial: false, zeroOnly: false, slackDown: false, dbDown: false };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    state.requests.push(path);
    if (url.hostname === "db.invalid") {
      if (path === "/rest/v1/rpc/claim_live_attendance_review") return Response.json(job.notified_at ? [] : [job]);
      const q = url.searchParams;
      if (path === "/rest/v1/kaitlyn_zoom_posts") {
        assert.equal(q.get("bot_id"), "eq.session-bot");
        assert.equal(q.get("key"), "eq.pitch");
        assert.equal(q.get("posted_at"), "not.is.null");
        assert.equal(q.get("order"), "posted_at.asc");
        assert.equal(q.get("limit"), "1");
        if (state.failPost) return new Response(null, { status: 400 });
        return Response.json(post ? [{ posted_at: post }] : []);
      }
      assert.equal(q.get("event_id"), "eq.live");
      assert.equal(q.get("session_date"), "eq.2027-01-05");
      if (path === "/rest/v1/live_sessions") return Response.json({
        event_id: "live", session_date: job.session_date, kaitlyn_bot_id: q.get("select")?.includes("kaitlyn_bot_id") ? "session-bot" : null,
        starts_at: time(0), zoom_starts_at: null,
        event: { slug: job.slug, pitch_at_seconds: 3900 },
      });
      if (path === "/rest/v1/live_control_presses") return Response.json(press ? [{ pressed_at: press }] : []);
      if (path === "/rest/v1/live_attendance_reviews") {
        assert.equal(init?.method, "PATCH");
        assert.equal(q.get("next_attempt_at"), "eq." + job.lease);
        assert.equal(q.get("notified_at"), "is.null");
        if (state.dbDown) return new Response(null, { status: 400 });
        Object.assign(job, JSON.parse(String(init?.body)));
        return Response.json({ event_id: "live" });
      }
      const offset = Number(q.get("offset"));
      if (path === "/rest/v1/registrants") return Response.json(seats.slice(offset, offset + 3));
      if (path === "/rest/v1/bookings") {
        assert.equal(q.get("status"), "eq.scheduled");
        return Response.json(offset ? [] : [{ registrant_id: seats[1].id }]);
      }
    }
    if (url.hostname === "zoom.us") return Response.json({ access_token: "fixture" });
    if (path === "/v2/past_webinars/123/instances") return Response.json({ webinars: [{ occurrence_id: "occ", uuid: "right" }] });
    if (path === "/v2/report/webinars/right/participants") {
      const participants = [visit("z0", 0, state.zeroOnly ? 0 : 1200), visit("z1", 60, 60), { ...visit("z2", 1, 60), user_email: seats[3].email }];
      return Response.json({ participants, total_records: participants.length + Number(state.partial) });
    }
    if (url.hostname === "bridge.invalid") {
      assert.ok(job.review || job.attempt === 7 || job.attempt === null);
      state.notices.push(JSON.parse(String(init?.body)).notice);
      return Response.json({ ok: !state.slackDown });
    }
    throw Error("Unexpected request");
  };
  return state;
}

test("unauthorized performs no I/O", async () => {
  const state = fixture();
  assert.equal((await call("wrong")).status, 401);
  assert.deepEqual(state.requests, []);
});

test("missing webhook feed still stages Jan 5 and posts all eight counts once, no AC calls", async () => {
  const state = fixture();
  const response = await call();
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).counts, { registered: 6, joined: 1, attended: 0, leftEarly: 1, noShow: 3, held: 2, booked: 1, unmatched: 1 });
  assert.deepEqual(await (await call()).json(), { skipped: "nothing due" });
  assert.equal(state.notices.length, 1);
  const [notice] = state.notices;
  assert.equal(notice.kind, "alert");
  assert.deepEqual(noticeIssues(notice), []);
  const text = renderNotice(notice);
  for (const part of ["missing live feed", "6 registered", "1 joined", "0 attended", "1 left early", "3 no-show", "2 held", "1 unmatched", "1 booked"]) {
    assert.ok(text.includes(part), part);
  }
  assert.doesNotMatch(text, /@|seat-|z0/);
  assert.ok(!state.requests.some(p => /outcome|contact|tags/.test(p)));
});

test("collection saves the earliest confirmed Zoom pitch or control press, then falls back to the offset", async () => {
  for (const [press, post, expected] of [
    [null, time(1200), 1200], [time(1300), time(1100), 1100],
    [time(1201), time(1400), 1201], [time(1300), null, 1300], [null, null, 3900],
  ] as const) {
    const { job } = fixture(press, post);
    assert.equal((await call()).status, 200);
    assert.equal(job.review?.pitch, Date.parse(time(expected)));
    assert.equal(job.review?.rows[0].attended, expected <= 1200);
  }
});

test("an unreadable Zoom post history retries instead of saving a potentially later pitch", async () => {
  const state = fixture(time(1300));
  state.failPost = true;
  assert.deepEqual(await (await call()).json(), { retry: true, attempt: 1 });
  assert.equal(state.job.review, null);
});

test("all zero-length matches retry and alert without staging a no-show list", async () => {
  const state = fixture();
  state.zeroOnly = true;
  assert.deepEqual(await (await call()).json(), { retry: true, attempt: 1 });
  assert.equal(state.notices.length, 0);
  state.job.attempt = 7;
  assert.equal((await call()).status, 200);
  assert.equal(state.job.review, null);
  assert.equal(state.notices[0].kind, "alert");
  assert.match(state.notices[0].headline, /six retries/);
});

test("partial report stays unstaged through six retries, then alerts without another Zoom read", async () => {
  const state = fixture();
  state.partial = true;
  for (let attempt = 1; attempt <= 7; attempt++) {
    state.job.attempt = attempt;
    assert.equal((await call()).status, 200);
    assert.equal(state.notices.length, attempt === 7 ? 1 : 0);
    assert.equal(state.job.review, null);
  }
  assert.equal(state.notices[0].kind, "alert");
  assert.match(state.notices[0].headline, /six retries/);
  assert.deepEqual(await (await call()).json(), { skipped: "nothing due" });
  assert.equal(state.requests.filter(p => p.includes("/participants")).length, 7);
});

test("failed staging suppresses Slack, failed Slack reuses the saved review", async () => {
  const state = fixture();
  state.job.feed_seen = true;
  state.dbDown = true;
  assert.equal((await call()).status, 503);
  assert.equal(state.notices.length, 0);
  state.dbDown = false;
  state.slackDown = true;
  assert.equal((await call()).status, 503);
  assert.ok(state.job.review);
  state.slackDown = false;
  assert.equal((await call()).status, 200);
  assert.equal(state.notices[1].kind, "read");
  assert.equal(state.requests.filter(p => p.includes("/participants")).length, 2);
});
