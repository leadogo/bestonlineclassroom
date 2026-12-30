import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { personalZoom, vipSeries, vipZoom } from "./vip-zoom.ts";
import { vipHosts } from "./vip-host.ts";

const env = { CHALLENGE_VIP_MEETING_ID: "12345678901", ZOOM_ACCOUNT_ID: "test", ZOOM_CLIENT_ID: "test", ZOOM_CLIENT_SECRET: "test" };
const room = { meeting_id: env.CHALLENGE_VIP_MEETING_ID, occurrence_id: "1234" };
const person = { zoom_id: null, buyer: "Ana Jones", email: "ana@example.invalid" };
const url = "https://us02web.zoom.us/j/" + room.meeting_id + "?tk=personal";
const winter = "2027-01-13T01:30:00Z", summer = "2027-03-24T00:30:00Z";

function fixture(duration?: number, minutes = 30) {
  const state = { scope: ["meeting:read:meeting:admin","meeting:write:registrant:admin","meeting:update:registrant_status:admin",
    "meeting:read:list_registrants:admin","meeting:read:registrant:admin"].join(" "),
    starts: [winter, summer], settings: { ...vipSeries.settings }, status: "", email: person.email, join: url, writes: [] as string[], bots: 0 };
  const send: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.pathname === "/oauth/token") return Response.json({ access_token: "fake", scope: state.scope });
    if (u.hostname.endsWith(".recall.ai")) {
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.meeting_url, url);
      assert.equal(payload.zoom.user_email, "bot@example.invalid");
      assert.match(payload.recording_config.realtime_endpoints[0].url, /recall\?vip=1$/);
      state.bots++;
      return Response.json({ id: "11111111-2222-3333-4444-555555555555" });
    }
    const path = "/v2/meetings/" + room.meeting_id;
    assert.ok(u.pathname.startsWith(path));
    const part = u.pathname.slice(path.length);
    const record = { id: "person", email: state.email, status: state.status, join_url: state.join };
    if (!part) return Response.json({ ...vipSeries, duration, settings: state.settings, id: Number(room.meeting_id),
      occurrences: state.starts.map((start_time,i) => ({ start_time, status: "available", duration: minutes, occurrence_id: String(1234+i) })) });
    if (part === "/registrants/person") return Response.json(record);
    if (init?.method === "POST") {
      assert.equal(u.searchParams.get("occurrence_ids"), room.occurrence_id);
      const body = JSON.parse(String(init.body));
      assert.equal(body.auto_approve, false);
      assert.equal(body.registrants_confirmation_email, false);
      state.email = body.email;
      state.status = "pending";
      state.writes.push("add");
      return Response.json({ registrant_id: "person" });
    }
    assert.equal(u.searchParams.get("occurrence_id"), room.occurrence_id);
    if (part === "/registrants/status") {
      assert.equal(init?.method,"PUT");
      const body = JSON.parse(String(init.body));
      assert.deepEqual(body.registrants, [{ id:"person", email: state.email }]);
      state.writes.push(body.action);
      state.status = body.action === "approve" ? "approved" : "";
      return new Response(null, { status: 204 });
    }
    assert.equal(part, "/registrants");
    return Response.json({ registrants: u.searchParams.get("status") === state.status ? [record] : [] });
  };
  return { state, send, api: vipZoom(env,send) };
}

test("recurring Zoom can omit series duration but the selected occurrence must last 30 minutes", async () => {
  assert.deepEqual(await fixture().api.occurrence(winter), room);
  assert.deepEqual(await fixture(30).api.occurrence(winter), room);
  await assert.rejects(fixture(60).api.occurrence(winter), /Unsafe VIP meeting/);
  await assert.rejects(fixture(undefined, 60).api.occurrence(winter), /Missing VIP occurrence/);
});

test("manual, waiting room, one device and exact Eastern Day 2 time across DST", async () => {
  const { api, state } = fixture();
  assert.equal(vipSeries.settings.approval_type,1);
  assert.equal(vipSeries.settings.registration_type,2);
  assert.equal(vipSeries.settings.allow_multiple_devices,false);
  assert.equal(vipSeries.timezone,"America/New_York");
  assert.equal(vipSeries.start_time, "2027-01-12T20:30:00");
  assert.equal(vipSeries.duration, 30);
  assert.deepEqual(await api.occurrence(winter), room);
  assert.equal((await api.occurrence(summer)).occurrence_id, "1235");
  await assert.rejects(api.occurrence("2027-03-24T02:00:00Z"));
  // Even a matching old Zoom occurrence cannot admit a 9 PM reservation.
  state.starts.push("2027-01-13T02:00:00Z", "2027-03-24T01:00:00Z");
  for (const old of state.starts.slice(2)) await assert.rejects(api.occurrence(old));
  state.settings.waiting_room = false;
  await assert.rejects(api.occurrence(winter));
  const missing = fixture();
  missing.state.scope = "meeting:read:meeting:admin";
  await assert.rejects(missing.api.occurrence(winter));
  assert.throws(() => vipZoom({}));
  assert.deepEqual(state.writes,[]);
});

test("approve only the paid registrant, recover a lost add response and cancel once", async () => {
  const { api, state } = fixture();
  const reg = api.registration(room,person);
  await assert.rejects(reg.approve(async () => { throw Error("lost lease"); }));
  const save = async (id: string) => { assert.equal(id,"person"); };
  assert.deepEqual(state.writes,["add"]);
  assert.equal(await reg.approve(save), url);
  assert.equal(await reg.approve(save), url);
  state.join = "https://zoom.us/j/12345678901";
  await assert.rejects(reg.approve(save));
  assert.ok(!personalZoom(url.replace("zoom.us","zoom.us.evil.invalid"),room.meeting_id));
  assert.ok(!personalZoom(url,"999999999"));
  await reg.cancel();
  await reg.cancel();
  assert.deepEqual(state.writes, ["add","approve","cancel"]);
});

test("one Kaitlyn join per eligible VIP occurrence with its own identity and isolated callback", async () => {
  const { state, send } = fixture();
  const session = { ...room, starts_at: winter, session: { kaitlyn_stopped: false, status: "On" }, kaitlyn_bot_id: null };
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    if (String(input).includes("/challenge_vip?")) return Response.json([{ payment_id: "pay_one" }]);
    if (init?.body) Object.assign(session, JSON.parse(String(init.body)));
    return Response.json([session]);
  } } });
  const settings = { ...env, RECALL_API_KEY: "fixture", RECALL_ZOOM_EMAIL: "bot@example.invalid",
    RECALL_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(32, 2).toString("base64"), KAITLYN_ZOOM_DESK_TS: "123.345" };
  for (let i=0; i<2; i++) assert.deepEqual(await vipHosts(db, settings, send, Date.parse(winter)), { failed: 0 });
  assert.equal(state.bots,1);
  assert.equal(state.email, settings.RECALL_ZOOM_EMAIL);
});

test("concurrent cron ticks stop an ambiguous VIP bot once, even if the Slack response is lost", async t => {
  const row = { ...room, starts_at: winter, session: { kaitlyn_stopped: false, status: "On" },
    claimed_at: winter, kaitlyn_bot_id: null, stopped: false, alert_claimed_at: null };
  let alerts = 0;
  const logs = t.mock.method(console, "error", () => {});
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams } = new URL(String(input));
    if (pathname.endsWith("/challenge_vip")) return Response.json([{ payment_id: "pay_one" }]);
    assert.ok(pathname.endsWith("/challenge_vip_rooms"));
    if (init?.body) {
      assert.equal(searchParams.get("occurrence_id"), "eq." + room.occurrence_id);
      assert.equal(searchParams.get("alert_claimed_at"), "is.null");
      assert.equal(searchParams.get("kaitlyn_bot_id"), "is.null");
      if (row.alert_claimed_at || row.stopped) return Response.json([]);
      Object.assign(row, JSON.parse(String(init.body)));
    }
    return Response.json(row.stopped && !init?.body ? [] : [row]);
  } } });
  const run = () => vipHosts(db, env, async () => assert.fail("no provider request"), Date.parse(winter),
    async (channel, notice) => {
      assert.equal(channel, "C087WRUKNBB");
      assert.equal(notice.kind, "alert");
      assert.equal(notice.headline, "Check Kaitlyn’s AI Realtor Challenge VIP bot in Recall");
      assert.match(notice.note!, /1234/);
      alerts++;
      throw Error("timeout");
    });
  for (const res of [...await Promise.all([run(), run()]), await run()]) assert.deepEqual(res, { failed: 0 });
  assert.ok(row.alert_claimed_at);
  assert.equal(row.stopped, true);
  assert.equal(alerts, 1);
  assert.equal(logs.mock.calls.length, 1);
});

test("Recall opens at 8:20 PM Eastern and closes at 9 PM for both standard and daylight time", async () => {
  for (const starts_at of [winter, summer]) {
    const start = Date.parse(starts_at);
    let rosterChecks = 0;
    const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async input => {
      const { pathname, searchParams } = new URL(String(input));
      if (pathname.endsWith("/challenge_vip")) {
        rosterChecks++;
        return Response.json([]);
      }
      assert.ok(pathname.endsWith("/challenge_vip_rooms"));
      const bounds = searchParams.getAll("starts_at");
      const matches = bounds.length === 2 && bounds.every(bound => {
        const limit = Date.parse(bound.slice(bound.indexOf(".") + 1));
        return bound.startsWith("gt.") ? start > limit : bound.startsWith("lte.") && start <= limit;
      });
      return Response.json(matches ? [{ ...room, starts_at, session: { status: "On" } }] : []);
    } } });
    const tick = (offset: number) => vipHosts(db, { ...env, RECALL_API_KEY: "fixture" }, async () => assert.fail(), start + offset);
    for (const [offset, expected] of [[-600001,0], [-600000,1], [0,2], [1799999,3], [1800000,3]]) {
      assert.deepEqual(await tick(offset), { failed: 0 });
      assert.equal(rosterChecks, expected);
    }
  }
});
