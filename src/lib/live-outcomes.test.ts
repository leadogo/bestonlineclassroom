import test from "node:test";
import assert from "node:assert/strict";

// One isolated node:test process. Drive the real Supabase client, Zoom auth,
// pagination and paced AC helpers against in-memory HTTP fixtures only.
Object.assign(process.env, {
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture",
  ZOOM_ACCOUNT_ID: "a", ZOOM_CLIENT_ID: "b", ZOOM_CLIENT_SECRET: "c",
});
const { planCronOutcomes, planOutcomeTags, pushOutcomeTags } = await import("./outcome-push.ts");
const { adminReview, releaseAttendance, atOffer, attendanceTags } = await import("./attendance-release.ts");
const { attendanceReview } = await import("./attendance-review.ts");
const now = Date.parse("2027-01-05T20:15:00-05:00");
// Advance past the AC pacing interval without sleeping between fake requests.
let clock = now;
const session_date = "2027-01-05";
const tags = { attended: "stayed", left_early: "early", missed: "absent", registered: "signed up" };

function fixture() {
  process.env.live_outcomes_enabled = "1";
  delete process.env.zoom_attendance_enabled;
  const event = { slug: "new-funnel", join_mode: "zoom", zoom_webinar_id: "123", pitch_at_seconds: 1800 as number | null, tags: { ...tags } as Record<string, string> };
  const session = { session: null as string | null, event_id: "live", event, session_date, zoom_occurrence_id: "5678",
    kaitlyn_bot_id: null as string | null, zoom_starts_at: null as string | null,
    starts_at: "2027-01-06T00:00:00Z", ends_at: "2027-01-06T00:45:00Z" };
  const seats = ["1", "2", "3"].map(id => ({
    id, email: id + "@example.test", zoom_registrant_id: "zoom-" + id, first_name: "Jo",
    outcome_tags: [] as { tag: string }[],
  }));
  const registered = "4";
  const contacts = seats.map(() => new Set([registered]));
  const state = {
    session, event, seats, contacts, createdTags: [] as string[], failedTagSearch: "",
    snapshot: null as null | { review: ReturnType<typeof attendanceReview> & { release?: { by: string; at: string; manual: boolean; offer: string } }; notified_at: string | null },
    post: null as string | null, presses: [] as string[], failPress: false, releases: 0, tagIds: new Map<string, string>(), liveReads: 0, reports: 0, acWrites: 0, acReads: 0,
    vacation: false, empty: false, failSecond: false, rejoin: false, room: false, failRemoval: false, forbidden: false,
    middleSlash: false, badTimes: false, failSession: false, failedReads: 0,
    occurrence: "5678", later: [] as typeof seats,
  };
  const room = { slug: "ailg-r", id: "r", timezone: "America/New_York", start_time: "19:00", video_seconds: 2700,
    tags: { registered: "ailgr_registered", attended: "ailgr_attended", left_early: "ailgr_leftearly", missed: "ailgr_missed" } };
  const roomSeat = { registrant_id: "r1", session_date, registered: true, missed: true, email: "r@example.test" };
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const path = url.pathname;
    const q = url.searchParams;
    const json = Response.json;
    if (url.host === "db.invalid") {
      if (q.has("offset") && q.get("offset") !== "0") return json([]);
      if (path === "/rest/v1/events") return json(state.room ? [event, room] : [event]);
      if (path === "/rest/v1/registrant_outcomes") {
        assert.equal(q.get("event_id"), "eq.r");
        return json([roomSeat]);
      }
      if (path === "/rest/v1/live_sessions") {
        state.liveReads++;
        if (session.kaitlyn_bot_id) assert.ok(q.get("select")?.includes("kaitlyn_bot_id"));
        if (q.get("status") === "neq.Vacation" && state.vacation) return json([]);
        assert.equal(q.get("event.join_mode"), "eq.zoom");
        if (q.has("event.slug")) {
          assert.equal(q.get("session_date"), "eq." + session.session_date);
          assert.equal(q.get("event.slug"), "eq." + event.slug);
          return json([session]);
        }
        const end = Date.parse(session.ends_at);
        const filters = q.get("or")!;
        const since = filters.match(/ends_at\.gte\.([^,]+)/)![1];
        const until = filters.match(/ends_at\.lte\.([^)]+)/)![1];
        const sessions = state.failSession ? [session, { ...session, event_id: "timeout" }] : [session];
        return json(end <= Date.parse(until) && end >= Date.parse(since) ? sessions : []);
      }
      if (path === "/rest/v1/live_attendance_reviews") {
        assert.equal(q.get("event_id"), "eq.live");
        assert.equal(q.get("session_date"), "eq." + session.session_date);
        if (init?.method === "PATCH") {
          assert.equal(q.get("review->release"), "is.null");
          assert.equal(q.get("notified_at"), "eq." + state.snapshot!.notified_at);
          assert.equal(q.get("select"), "event_id");
          if (state.snapshot!.review.release) return json([]);
          state.releases++;
          state.snapshot!.review = JSON.parse(String(init.body)).review;
          return json([{ event_id: session.event_id }]);
        }
        return json(state.snapshot ? [state.snapshot] : []);
      }
      if (path === "/rest/v1/kaitlyn_zoom_posts") {
        assert.equal(q.get("bot_id"), "eq.session-bot");
        return json(state.post ? [{ posted_at: state.post }] : []);
      }
      if (path === "/rest/v1/live_control_presses") {
        assert.equal(q.get("event_id"), "eq.live");
        assert.equal(q.get("session_date"), "eq." + session.session_date);
        assert.equal(q.get("action"), "eq.booking");
        assert.equal(q.get("order"), "pressed_at.asc");
        assert.equal(q.get("limit"), "1");
        if (state.failPress) return new Response(null, { status: 400 });
        return json([...state.presses].sort().slice(0, 1).map(pressed_at => ({ pressed_at })));
      }
      if (path === "/rest/v1/registrants") {
        if (q.get("event_id") === "eq.timeout") {
          state.failedReads++;
          throw new DOMException("Read timed out", "AbortError");
        }
        assert.equal(q.get("event_id"), "eq.live");
        assert.equal(q.get("source"), "neq.test");
        if (q.get("session_date") === "gt." + session.session_date) return json(state.later);
        assert.equal(q.get("session_date"), "eq." + session.session_date);
        assert.equal(q.get("blocked_at"), "is.null");
        return json(seats);
      }
      if (path === "/rest/v1/outcome_tags") {
        if (init?.method !== "POST") return json([]);
        for (const row of [JSON.parse(String(init.body))].flat()) {
          seats.find(s => s.id === row.registrant_id)!.outcome_tags.push({ tag: row.tag });
        }
        return json({});
      }
    }
    if (url.host === "zoom.us") return json({ access_token: "fake" });
    if (path === "/v2/past_webinars/123/instances") return json({ webinars: [
      { occurrence_id: "other", uuid: "wrong" }, { occurrence_id: state.occurrence, uuid: state.middleSlash ? "a//b==" : "/right==" },
    ] });
    const report = "/v2/report/webinars/" + (state.middleSlash ? "a%252F%252Fb%253D%253D" : "%252Fright%253D%253D");
    if (path === report + "/participants") {
      state.reports++;
      assert.equal(q.get("include_fields"), "registrant_id");
      if (state.empty) return json({ participants: [], total_records: 0 });
      const join_time = "2027-01-06T00:01:00Z";
      if (!q.has("next_page_token")) return json({ next_page_token: "next", total_records: 2 + Number(state.rejoin) + Number(state.badTimes),
        participants: [{ registrant_id: "zoom-1", user_email: "3@example.test", join_time, leave_time: "2027-01-06T00:39:00Z" }] });
      assert.equal(q.get("next_page_token"), "next");
      if (state.failSecond) return new Response(null, { status: 503 });
      return json({ participants: [
        { user_email: "2@EXAMPLE.TEST", join_time, leave_time: state.badTimes ? undefined : "2027-01-06T00:29:59Z" },
        ...(state.badTimes ? [{ registrant_id: "zoom-1", join_time, leave_time: "2027-01-06T00:00:00Z" }] : []),
        ...(state.rejoin ? [{ registrant_id: "zoom-2", join_time: "2027-01-06T00:29:59Z", leave_time: "2027-01-06T00:30:00Z" }] : []),
      ] });
    }
    if (url.host === "ac.invalid") {
      if (!init?.method || init.method === "GET") state.acReads++;
      if (path === "/api/3/contacts") return json({ contacts: [{ id: q.get("email")![0] }] });
      if (path === "/api/3/tags" && init?.method === "POST") {
        const { tag, tagType } = JSON.parse(String(init.body)).tag;
        assert.equal(tagType, "contact");
        state.acWrites++;
        state.createdTags.push(tag);
        const id = String(300 + state.createdTags.length);
        state.tagIds.set(tag, id);
        return json({ tag: { id, tag } });
      }
      if (path === "/api/3/tags" && state.tagIds.size) {
        const tag = q.get("search")!;
        if (state.failedTagSearch === tag) return new Response(null, { status: 503 });
        const id = state.tagIds.get(tag);
        return json({ tags: id ? [{ tag, id }] : [] });
      }
      if (path === "/api/3/tags") return json({ tags: Object.values(tags).map((tag, i) => ({
        tag, id: state.forbidden && tag === tags.registered ? "447" : String(i + 1),
      })) });
      const contact = path.match(/^\/api\/3\/contacts\/(\d+)\/contactTags$/)?.[1];
      if (contact) return json({ contactTags: Array.from(contacts[Number(contact) - 1], tag => ({ tag, id: contact + "-" + tag })) });
      state.acWrites++;
      if (path === "/api/3/contactTags" && init?.method === "POST") {
        const { contact, tag } = JSON.parse(String(init.body)).contactTag;
        contacts[Number(contact) - 1].add(tag);
        return json({ contactTag: { id: contact + "-" + tag } });
      }
      if (init?.method === "DELETE") {
        if (state.failRemoval) return new Response(null, { status: 503 });
        const [id, tag] = path.split("/").pop()!.split("-");
        contacts[Number(id) - 1].delete(tag);
        return json({});
      }
    }
    throw Error("Unexpected fixture request " + path);
  };
  return state;
}

test("live outcomes default off, then due exactly at 7:45 ET + 30 minutes, with an unchanged room plan", async () => {
  const f = fixture();
  f.room = true;
  delete process.env.live_outcomes_enabled;
  const before = await planOutcomeTags(now);
  assert.deepEqual(before.map(p => p.tag), ["ailgr_missed", "ailgr_registered"]);
  assert.deepEqual((await planCronOutcomes(now)).plan, before);
  assert.equal(f.liveReads, 0);
  process.env.live_outcomes_enabled = "1";
  assert.deepEqual((await planCronOutcomes(now - 60_000)).plan, await planOutcomeTags(now - 60_000));
  assert.equal(f.reports, 0);
  const { plan } = await planCronOutcomes(now);
  assert.equal(plan.length, 5);
  assert.equal(JSON.stringify(plan.slice(0, before.length)), JSON.stringify(before));
  assert.deepEqual(plan.slice(before.length).map(p => p.tag), ["stayed", "early", "absent"]);
  assert.equal(f.reports, 2);
  assert.equal(f.acWrites, 0);
});

test("ID wins over another seat's email, fallback ignores case, rejoin through pitch and no pitch count as attended", async () => {
  const f = fixture();
  f.rejoin = true;
  assert.deepEqual((await planCronOutcomes(now)).plan.map(p => p.tag), ["stayed", "stayed", "absent"]);
  f.rejoin = false;
  f.event.pitch_at_seconds = null;
  assert.deepEqual((await planCronOutcomes(now)).plan.map(p => p.tag), ["stayed", "stayed", "absent"]);
});

test("empty, unavailable or partial reports never become no-shows; retries stay owed", async t => {
  const f = fixture();
  t.mock.method(Date, "now", () => clock += 250);
  const log = t.mock.method(console, "error", () => {});
  f.empty = true;
  assert.deepEqual(await pushOutcomeTags(), { sent: 0, failed: 0, owed: 3, emptyReports: 1, invalidRows: 0 });
  assert.deepEqual(log.mock.calls[0].arguments, ["[live-outcomes] empty-report", { event: "new-funnel", session_date }]);
  f.empty = false;
  f.failSecond = true;
  assert.deepEqual(await planCronOutcomes(now), { plan: [], waiting: 3, emptyReports: 0, invalidRows: 0 });
  f.occurrence = "different";
  assert.equal((await planCronOutcomes(now)).waiting, 3);
  assert.equal(f.acWrites, 0);
  assert.ok(f.seats.every(s => s.outcome_tags.length === 0));
});

test("one outcome each across two pages, stale outcome and registered removed, second run sends nothing", async t => {
  const f = fixture();
  t.mock.method(Date, "now", () => clock += 250);
  f.contacts[0].add("3");
  assert.deepEqual(await pushOutcomeTags(), { sent: 3, failed: 0, owed: 0, emptyReports: 0, invalidRows: 0 });
  assert.deepEqual(f.contacts.map(c => [...c]), [["1"], ["2"], ["3"]]);
  assert.deepEqual(f.seats.map(s => s.outcome_tags), [[{ tag: "stayed" }], [{ tag: "early" }], [{ tag: "absent" }]]);
  assert.deepEqual(await pushOutcomeTags(), { sent: 0, failed: 0, owed: 0, emptyReports: 0, invalidRows: 0 });
  assert.equal(f.acWrites, 7);
  assert.equal(f.reports, 2);
});

test("unsafe configuration and tag 447 fail closed; a failed untag retries without a second add", async t => {
  const f = fixture();
  t.mock.method(Date, "now", () => clock += 250);
  f.seats.splice(1);
  f.event.tags.registered = "ailgr_registered";
  assert.equal((await planCronOutcomes(now)).waiting, 1);
  f.event.tags.registered = tags.registered;
  f.forbidden = true;
  assert.equal((await pushOutcomeTags()).failed, 1);
  assert.equal(f.acWrites, 0);
  f.forbidden = false;
  f.failRemoval = true;
  assert.equal((await pushOutcomeTags()).owed, 1);
  assert.deepEqual(f.seats[0].outcome_tags, []);
  f.failRemoval = false;
  assert.equal((await pushOutcomeTags()).sent, 1);
  assert.equal(f.acWrites, 3);
  assert.deepEqual([...f.contacts[0]], ["1"]);
});

test("an older retry preserves a later registration and cannot replace a newer outcome", async t => {
  const f = fixture();
  t.mock.method(Date, "now", () => clock += 250);
  f.later = [{ ...f.seats[0], id: "next" }, { ...f.seats[1], id: "newer", outcome_tags: [{ tag: tags.attended }] }];
  assert.deepEqual((await pushOutcomeTags()).sent, 2);
  assert.deepEqual(f.contacts.map(c => [...c]), [["4", "1"], ["4"], ["3"]]);
});

test("missing and reversed intervals skip only bad rows, keeping a matching seat owed until a valid visit", async t => {
  const f = fixture();
  t.mock.method(Date, "now", () => clock += 250);
  f.badTimes = true;
  const dry = await planCronOutcomes(now);
  assert.deepEqual(dry.plan.map(p => p.tag), ["stayed", "absent"]);
  assert.equal(dry.invalidRows, 2);
  assert.equal(dry.waiting, 1);
  assert.deepEqual(await pushOutcomeTags(), { sent: 2, failed: 0, owed: 1, emptyReports: 0, invalidRows: 2 });
  assert.deepEqual([...f.contacts[1]], ["4"]);
  f.rejoin = true;
  assert.deepEqual((await planCronOutcomes(now)).plan.map(p => p.tag), ["stayed"]);
});

test("a database timeout on the next session preserves work already planned", async () => {
  const f = fixture();
  f.failSession = true;
  const { plan } = await planCronOutcomes(now);
  assert.ok(f.failedReads > 0);
  assert.deepEqual(plan.map(p => p.tag), ["stayed", "early", "absent"]);
});

test("a UUID with // in the middle is double encoded for both report pages", async () => {
  const f = fixture();
  f.middleSlash = true;
  assert.equal((await planCronOutcomes(now)).plan.length, 3);
  assert.equal(f.reports, 2);
});

test("directory Vacation suppresses the Zoom report and leaves the AILG-R plan intact", async () => {
  const f = fixture();
  f.vacation = f.room = true;
  process.env.live_directory_enabled = "1";
  try {
    assert.deepEqual((await planCronOutcomes(now)).plan, await planOutcomeTags(now));
    process.env.live_directory_enabled = "0";
    assert.deepEqual((await planCronOutcomes(now)).plan, await planOutcomeTags(now));
    assert.equal(f.liveReads, 2);
    assert.equal(f.reports, 0);
  } finally { delete process.env.live_directory_enabled; }
});

const admin = { role: "admin", id: "main" };
const moderator = { role: "moderator", id: "mod" };
const firstPress = "2027-01-06T00:25:00Z";

function staged(pitch: number | null = Date.parse(firstPress)) {
  const f = fixture();
  process.env.zoom_attendance_enabled = "1";
  f.event.slug = "ailg-l";
  f.presses = ["2027-01-06T00:40:00Z", firstPress];
  const review = attendanceReview(f.seats.map(s => ({ ...s, source: "site", blocked_at: null })), [
    { registrant_id: "zoom-1", join_time: f.session.starts_at, leave_time: "2027-01-06T00:20:00Z" },
    { registrant_id: "zoom-2", join_time: f.session.starts_at, leave_time: f.session.ends_at },
  ], [], pitch);
  f.snapshot = { review, notified_at: new Date(now).toISOString() };
  f.tagIds.set(f.event.tags.registered, "4");
  for (const [i, tag] of ["ailgl_2027-01-05_leftearly", "ailgl_leftearly", "ailgl_2027-01-05_attended",
    "ailgl_attended", "ailgl_stayed_offer", "ailgl_2027-01-05_noshow", "ailgl_noshow"].entries()) {
    f.tagIds.set(tag, String(i + 10));
  }
  return f;
}

function confirm(time = "") {
  const form = new FormData();
  form.set("matches", "yes");
  form.set("time", time);
  return form;
}

test("Jan 5 never falls back to pitch, even with MAR-73 on, missing review or failed Slack", async () => {
  const f = staged();
  delete process.env.zoom_attendance_enabled;
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  assert.equal((await planCronOutcomes(now)).waiting, 3);
  f.snapshot!.notified_at = null;
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  f.snapshot = null;
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  assert.equal(f.acWrites + f.reports, 0);
});

test("only an admin confirming the current matching list with both switches on can release once", async () => {
  const f = staged();
  const event = f.event.slug;
  assert.equal(await adminReview(moderator, event, session_date), null);
  assert.equal(await adminReview(admin, "ailg-r", session_date), null);
  const { version, offer } = (await adminReview(admin, event, session_date))!;
  assert.equal(offer, firstPress);
  assert.equal(await releaseAttendance(moderator, event, session_date, version, confirm()), false);
  assert.equal(await releaseAttendance(admin, event, session_date, version, new FormData()), false);
  delete process.env.live_outcomes_enabled;
  assert.equal(await releaseAttendance(admin, event, session_date, version, confirm()), false);
  process.env.live_outcomes_enabled = "1";
  f.seats[0].email = "changed@example.test";
  assert.equal(await releaseAttendance(admin, event, session_date, version, confirm()), false);
  f.seats[0].email = "1@example.test";
  assert.equal(f.releases, 0);
  const results = await Promise.all([admin, { ...admin, id: "other" }].map(m => releaseAttendance(m, event, session_date, version, confirm("19:41"))));
  assert.deepEqual(results, [true, false]);
  assert.equal(await releaseAttendance(admin, event, session_date, version, confirm()), false);
  assert.equal(f.releases, 1);
  const audit = f.snapshot!.review.release!;
  assert.equal(audit.by, admin.id);
  assert.ok(Number.isFinite(Date.parse(audit.at)));
  assert.equal(audit.offer, firstPress);
  assert.equal(audit.manual, false);
  assert.equal(f.acWrites, 0);
  // 060 leaves tags empty. Only 082's registration mapping is needed after review.
  f.event.tags = { registered: "ailg-l_registered" };
  const { plan } = await planCronOutcomes(now);
  assert.ok(plan.every(p => "live" in p && p.live.names.registered === "ailg-l_registered"));
  assert.deepEqual(plan.map(p => p.tag), ["ailgl_2027-01-05_leftearly", "ailgl_2027-01-05_attended", "ailgl_2027-01-05_noshow"]);
  assert.equal(f.reports, 0);
});

test("a Zoom desk pitch alone satisfies the AILG offer gate and bonus", async () => {
  const f = staged();
  f.session.session_date = "2027-01-06";
  f.session.kaitlyn_bot_id = "session-bot";
  f.presses = [];
  f.post = firstPress;
  const current = await adminReview(admin, f.event.slug, f.session.session_date);
  assert.equal(current?.offer, firstPress);
  assert.equal(current?.ready, true);
  const { plan } = await planCronOutcomes(now);
  assert.equal(plan.length, 3);
  assert.ok("live" in plan[1] && plan[1].live.history?.includes("ailgl_stayed_offer"));
});

test("no booking press requires a valid manual Eastern time, a failed read cannot count as no press", async () => {
  const f = staged();
  f.presses = [];
  const event = f.event.slug;
  const { version } = (await adminReview(admin, event, session_date))!;
  f.failPress = true;
  await assert.rejects(releaseAttendance(admin, event, session_date, version, confirm("19:15")));
  f.failPress = false;
  for (const bad of ["", "25:00", "18:59", "19:45:01"]) {
    assert.equal(await releaseAttendance(admin, event, session_date, version, confirm(bad)), false);
  }
  assert.equal(f.releases, 0);
  assert.equal(await releaseAttendance(admin, event, session_date, version, confirm("19:15:10")), true);
  assert.equal(f.snapshot!.review.release!.offer, "2027-01-06T00:15:10.000Z");
  assert.equal(f.snapshot!.review.release!.manual, true);
  assert.equal(f.snapshot!.review.pitch, Date.parse(firstPress));
  assert.equal(f.snapshot!.review.counts.attended, 2);
  assert.equal(f.snapshot!.review.counts.leftEarly, 0);
  assert.equal((await planCronOutcomes(now)).plan[0].tag, "ailgl_2027-01-05_attended");
  assert.equal((await planCronOutcomes(now)).plan.length, 3);
});

test("offer grace bridges 120 seconds only with a rejoin", () => {
  assert.equal(atOffer([[0, 1000], [121000, 180000]], 60000), true);
  assert.equal(atOffer([[0, 1000], [122000, 180000]], 60000), false);
  assert.equal(atOffer([[0, 1000]], 1000), false);
  assert.equal(atOffer([[61000, 80000]], 60000), false);
  assert.equal(atOffer([[60000, 80000]], 60000), true);
});

test("later sessions auto-release only reviewed seats with a valid funnel and Challenge day", async () => {
  const f = staged();
  f.session.session_date = "2027-01-06";
  f.snapshot!.review.rows[1].unresolved = true;
  f.snapshot!.review.rows[2].registrant_id = "outsider";
  f.presses = [];
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  f.presses = [firstPress];
  for (const [slug, day, prefix] of [["ailg-l", "", "ailgl"], ["kai-live", "", "kail"],
    ["challenge", "d1", "chal_d1"], ["challenge", "d2", "chal_d2"]]) {
    f.event.slug = slug;
    f.session.session = day || null;
    const { plan } = await planCronOutcomes(now);
    assert.equal(plan.length, 1);
    const p = plan[0];
    assert.equal(p.registrant_id, "1");
    assert.ok("live" in p);
    assert.deepEqual(p.live.history, [prefix + "_2027-01-06_leftearly", prefix + "_leftearly"]);
  }
  f.session.session = null;
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  f.event.slug = "ailg-r";
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  assert.equal(f.acWrites + f.reports, 0);
});

test("Challenge admin review and cron use directory labels first, then the Eastern session weekday", async () => {
  const f = staged();
  f.event.slug = "challenge";
  f.event.tags.registered = "challenge_registered";
  for (const [date, label, prefix] of [
    ["2027-01-11", null, "chal_d1"], ["2027-01-12", null, "chal_d2"],
    ["2027-01-11", "d2", "chal_d2"], ["2027-01-12", "d1", "chal_d1"],
  ] as const) {
    f.session.session_date = date;
    f.session.session = label;
    assert.equal((await adminReview(admin, "challenge", date))?.funnel, prefix);
    const { plan } = await planCronOutcomes(now);
    assert.equal(plan.length, 3);
    const noShow = plan.find(p => p.registrant_id === "3");
    assert.ok(noShow && "live" in noShow);
    assert.equal(noShow.live.names.registered, "challenge_registered");
    assert.deepEqual(noShow.live.history, [prefix + "_" + date + "_noshow", prefix + "_noshow"]);
  }
  assert.equal(f.acWrites + f.reports, 0);
});

test("reviewed funnels use the configured registration tag and hold missing or recorded tags", async () => {
  const f = staged();
  f.session.session_date = "2027-01-06";
  for (const registered of ["", "ailgr_registered"]) {
    f.event.tags.registered = registered;
    assert.equal((await planCronOutcomes(now)).waiting, 3);
  }
  f.event.tags.registered = "custom_live_registration";
  const { plan } = await planCronOutcomes(now);
  assert.equal(plan.length, 3);
  assert.ok(plan.every(p => "live" in p && p.live.names.registered === "custom_live_registration"));
});

test("released history survives retries, 447, earlier outcomes and future registration", async t => {
  const f = staged();
  t.mock.method(Date, "now", () => clock += 250);
  const { version } = (await adminReview(admin, f.event.slug, session_date))!;
  await releaseAttendance(admin, f.event.slug, session_date, version, confirm());
  f.later = [{ ...f.seats[0], id: "next" }];
  f.contacts[0].add("16"); // already has a no-show from an earlier night
  f.tagIds.set("ailgl_stayed_offer", "447");
  f.tagIds.delete("ailgl_leftearly");
  f.tagIds.delete("ailgl_noshow");
  assert.equal((await pushOutcomeTags()).failed, 3);
  assert.equal(f.acWrites, 0);
  f.tagIds.set("ailgl_stayed_offer", "14");
  f.tagIds.set("ailgl_leftearly", "11");
  f.tagIds.set("ailgl_noshow", "16");
  f.failRemoval = true;
  assert.equal((await pushOutcomeTags()).owed, 2);
  const writes = f.acWrites;
  f.failRemoval = false;
  assert.equal((await pushOutcomeTags()).sent, 2);
  assert.equal((await pushOutcomeTags()).owed, 0);
  assert.equal(f.acWrites, writes + 2);
  assert.deepEqual(f.contacts.map(c => [...c]), [["4", "16", "10", "11"], ["12", "13", "14"], ["15", "16"]]);
  assert.equal(f.seats[0].outcome_tags.length, 2);
  assert.equal(f.reports, 0);
});

test("Katherine pushes reviewed KAIL outcomes and dated history with an empty event mapping", async t => {
  const f = staged();
  t.mock.method(Date, "now", () => clock += 250);
  f.session.session_date = "2027-01-06";
  f.event.slug = "kai-live";
  f.event.tags = {};
  f.later = [{ ...f.seats[1], id: "next" }];
  const expected = [
    ["kail_2027-01-06_leftearly", "kail_leftearly"],
    ["kail_2027-01-06_attended", "kail_attended", "kail_2027-01-06_stayed", "kail_stayed"],
    ["kail_2027-01-06_noshow", "kail_noshow"],
  ];
  const { plan } = await planCronOutcomes(now);
  assert.deepEqual(plan.map(p => "live" in p && p.live.history), expected);
  assert.ok(plan.every(p => "live" in p && p.live.names.registered === "kail_registered"));
  f.tagIds.set("kail_registered", "4");
  f.tagIds.set("kail_attended", "515");
  f.tagIds.set("kail_leftearly", "519");
  f.tagIds.set("kail_stayed", "521");

  process.env.live_outcomes_enabled = "0";
  assert.equal((await pushOutcomeTags()).sent, 0);
  assert.equal(f.acReads + f.acWrites, 0);
  process.env.live_outcomes_enabled = "1";
  f.failedTagSearch = "kail_2027-01-06_noshow";
  assert.equal((await pushOutcomeTags()).failed, 1);
  assert.deepEqual(f.createdTags, ["kail_2027-01-06_leftearly", "kail_2027-01-06_attended", "kail_2027-01-06_stayed"]);
  f.failedTagSearch = "";
  assert.equal((await pushOutcomeTags()).failed, 1); // missing rolling tag stays owed
  f.tagIds.set("kail_noshow", "447");
  assert.equal((await pushOutcomeTags()).failed, 1);
  assert.deepEqual([...f.contacts[2]], ["4"]);
  f.tagIds.set("kail_noshow", "517");
  assert.equal((await pushOutcomeTags()).sent, 1);
  assert.deepEqual(f.createdTags, ["kail_2027-01-06_leftearly", "kail_2027-01-06_attended",
    "kail_2027-01-06_stayed", "kail_2027-01-06_noshow"]);
  assert.deepEqual(f.seats.map(s => s.outcome_tags.map(t => t.tag)), expected);
  assert.deepEqual(f.contacts, expected.map((tags, i) =>
    new Set([...(i === 1 ? ["4"] : []), ...tags.map(tag => f.tagIds.get(tag))])));
  const writes = f.acWrites;
  assert.equal((await pushOutcomeTags()).owed, 0);
  assert.equal(f.acWrites, writes);
});

test("filling in the Zoom start after a push leaves the rerun plan empty", async t => {
  const f = staged(Date.parse("2027-01-06T00:30:00Z"));
  t.mock.method(Date, "now", () => clock += 250);
  f.session.session_date = "2027-01-06";
  f.event.slug = "kai-live";
  f.presses = [];
  f.tagIds.set("kail_registered", "4");
  f.tagIds.set("kail_attended", "515");
  f.tagIds.set("kail_leftearly", "519");
  f.tagIds.set("kail_stayed", "521");
  f.tagIds.set("kail_noshow", "517");
  assert.equal((await pushOutcomeTags()).sent, 3);
  assert.ok(f.contacts[0].has("519"));
  const writes = f.acWrites;
  // The first seat left at 00:20. Recomputing would move the pitch from 00:30 to 00:10.
  f.session.zoom_starts_at = "2027-01-05T23:40:00Z";
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  f.event.pitch_at_seconds = null;
  assert.deepEqual((await planCronOutcomes(now)).plan, []);
  assert.equal((await pushOutcomeTags()).owed, 0);
  assert.equal(f.acWrites, writes);
});

test("an old review missing its pitch stays on hold", async () => {
  const f = staged();
  f.session.session_date = "2027-01-06";
  Reflect.deleteProperty(f.snapshot!.review, "pitch");
  const { plan, waiting } = await planCronOutcomes(now);
  assert.deepEqual(plan, []);
  assert.equal(waiting, 3);
});

test("Katherine stayed requires an attended seat with 45 minutes of actual visits", () => {
  const { rows } = staged().snapshot!.review;
  const tags = (seconds: number) => attendanceTags("kail", session_date, { ...rows[1], seconds }, null);
  assert.ok(!tags(2699).includes("kail_stayed"));
  assert.ok(tags(2700).includes("kail_stayed"));
  assert.ok(tags(2701).includes("kail_stayed"));
});

test("Katherine uses the checkout press, or all joiners when no pitch exists", async () => {
  const f = staged();
  f.session.session_date = "2027-01-06";
  f.event.slug = "kai-live";
  f.event.pitch_at_seconds = null;
  const plan = async () => (await planCronOutcomes(now)).plan.map(p => "live" in p && p.live.history);
  assert.deepEqual((await plan())[0], ["kail_2027-01-06_leftearly", "kail_leftearly"]);
  f.presses = [];
  assert.deepEqual((await plan())[0], ["kail_2027-01-06_leftearly", "kail_leftearly"]);
  f.snapshot!.review.pitch = null;
  f.event.pitch_at_seconds = 3900;
  assert.deepEqual((await plan())[0], ["kail_2027-01-06_attended", "kail_attended"]);
  const stayed = (await plan())[1];
  assert.ok(stayed && stayed.includes("kail_stayed"));
});

test("Challenge remains preview-only even with a registration mapping", async t => {
  const f = staged();
  t.mock.method(Date, "now", () => clock += 250);
  f.session.session_date = "2027-01-11";
  f.session.session = "d1";
  f.event.slug = "challenge";
  f.event.tags.registered = "challenge_registered";
  assert.equal((await planCronOutcomes(now)).plan.length, 3);
  assert.equal((await pushOutcomeTags()).owed, 3);
  assert.equal(f.acWrites + f.acReads, 0);
});
