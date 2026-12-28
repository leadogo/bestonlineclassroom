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
const now = Date.parse("2027-01-05T20:15:00-05:00");
// Advance past the AC pacing interval without sleeping between fake requests.
let clock = now;
const session_date = "2027-01-05";
const tags = { attended: "stayed", left_early: "early", missed: "absent", registered: "signed up" };

function fixture() {
  process.env.live_outcomes_enabled = "1";
  const event = { slug: "new-funnel", join_mode: "zoom", zoom_webinar_id: "123", pitch_at_seconds: 1800 as number | null, tags: { ...tags } };
  const session = { event_id: "live", event, session_date, zoom_occurrence_id: "5678",
    starts_at: "2027-01-06T00:00:00Z", ends_at: "2027-01-06T00:45:00Z" };
  const seats = ["1", "2", "3"].map(id => ({
    id, email: id + "@example.test", zoom_registrant_id: "zoom-" + id, first_name: "Jo",
    outcome_tags: [] as { tag: string }[],
  }));
  const registered = "4";
  const contacts = seats.map(() => new Set([registered]));
  const state = {
    event, seats, contacts, liveReads: 0, reports: 0, acWrites: 0,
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
        if (q.get("status") === "neq.Vacation" && state.vacation) return json([]);
        assert.equal(q.get("event.join_mode"), "eq.zoom");
        const end = Date.parse(session.ends_at);
        const filters = q.getAll("ends_at");
        const until = filters.find(v => v.startsWith("lte."))!;
        const since = filters.find(v => v.startsWith("gte."))!;
        const sessions = state.failSession ? [session, { ...session, event_id: "timeout" }] : [session];
        return json(end <= Date.parse(until.slice(4)) && end >= Date.parse(since.slice(4)) ? sessions : []);
      }
      if (path === "/rest/v1/registrants") {
        if (q.get("event_id") === "eq.timeout") {
          state.failedReads++;
          throw new DOMException("Read timed out", "AbortError");
        }
        assert.equal(q.get("event_id"), "eq.live");
        assert.equal(q.get("source"), "neq.test");
        if (q.get("session_date") === "gt." + session_date) return json(state.later);
        assert.equal(q.get("session_date"), "eq." + session_date);
        return json(seats);
      }
      if (path === "/rest/v1/outcome_tags") {
        if (init?.method !== "POST") return json([]);
        const row = JSON.parse(String(init.body));
        seats[Number(row.registrant_id) - 1].outcome_tags.push({ tag: row.tag });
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
      if (path === "/api/3/contacts") return json({ contacts: [{ id: q.get("email")![0] }] });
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
