import test from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { recall } from "./recall.ts";
import { runZoomBots, zoomRooms } from "./zoom-bots.ts";
import { canPreview, loadControl } from "./live-control.ts";
import { controlPitch, pitchMessage, pitchTag } from "./live-pitch.ts";
import { postLink, zoomDesk } from "./zoom-desk.ts";
import { kaitlyn, runPress } from "./live-dispatch.ts";

const now = Date.now(), day = "2027-01-05", bot = "11111111-2222-3333-4444-555555555555";
const env = { live_sends_enabled: "1",
  RECALL_API_KEY: "fixture", RECALL_ZOOM_EMAIL: "bot@example.invalid",
  RECALL_WEBHOOK_SECRET: "whsec_" + Buffer.alloc(32, 3).toString("base64"), KAITLYN_ZOOM_DESK_TS: "123.345",
  RECALL_PANELIST_URLS: '{"86531146094":"https://us02web.zoom.us/w/86531146094?tk=fixture"}',
  AILG_L_WORKBOOK_URL: "https://example.invalid/book" };

function fixture(slug = "ailg-l") {
  const session = { event_id: "live", session_date: day, event: { slug, zoom_webinar_id: "86531146094" },
    starts_at: new Date(now + 600000), ends_at: new Date(now + 7200000), status: "On", kaitlyn_bot_id: null,
    kaitlyn_claimed_at: null, kaitlyn_stopped: false, kaitlyn_alerted: false, kaitlyn_present: null };
  const posts = new Map(), calls: string[] = [], alerts: string[] = [];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    const body = init?.body && JSON.parse(String(init.body));
    if (Number(q.get("offset"))) return Response.json([]);
    if (pathname.endsWith("/live_sessions")) {
      if ((q.has("kaitlyn_claimed_at") && session.kaitlyn_claimed_at) || (q.has("kaitlyn_alerted") && session.kaitlyn_alerted)) return Response.json([]);
      if (body) Object.assign(session, body);
      return Response.json([session]);
    }
    if (pathname.endsWith("/live_control_presses") || pathname.endsWith("/live_attendance_events")) return Response.json([]);
    assert.ok(pathname.endsWith("/kaitlyn_zoom_posts"));
    if (init?.method === "POST") {
      if (posts.has(body.key)) return Response.json({}, { status: 409 });
      posts.set(body.key, body);
    }
    if (init?.method === "PATCH") Object.assign(posts.get(q.get("key")!.slice(3)), body);
    return Response.json([...posts.values()]);
  } } });
  const fake: typeof fetch = async (url, init) => {
    calls.push(String(url));
    if (String(url).endsWith("/bot/")) {
      const payload = JSON.parse(String(init?.body));
      assert.equal(payload.bot_name, "Kaitlyn");
      assert.equal(payload.recording_config.retention, null);
      assert.deepEqual(payload.recording_config.realtime_endpoints, [{
        type: "webhook", url: "https://bestonlineclassroom.com/api/webhooks/recall", events: ["participant_events.chat_message"],
      }]);
      assert.match(payload.meeting_url, /86531146094\?tk=fixture/);
      return Response.json({ id: bot });
    }
    if (init?.body) assert.equal(JSON.parse(String(init.body)).to, "everyone");
    return Response.json({ status_changes: [{ code: "in_call_recording" }] });
  };
  const run = (at = now, send = fake, flags = env) => runZoomBots(flags, () => db, send,
    async (_, notice) => { alerts.push(notice.headline); return { ok: true }; }, at);
  return { session, run, db, posts, calls, alerts, fake };
}

test("ten minutes early, one bot even with concurrent cron, reruns and removal", async () => {
  for (const slug of zoomRooms) {
    const f = fixture(slug);
    assert.equal(await f.run(now - 1), 0);
    await Promise.all([f.run(), f.run()]);
    await f.run();
    assert.equal(f.calls.filter(url => url.endsWith("/bot/")).length, 1);
    assert.equal(f.session.kaitlyn_bot_id, bot);
    assert.equal(f.session.kaitlyn_present, true);
    await kaitlyn(bot, true, env, f.db, "challenge", f.fake);
    assert.equal(await f.run(), 0);
    assert.match(f.calls.at(-1)!, /leave_call/);
  }
});

test("no webinar, vacation, recorded room and production fake fail closed", async () => {
  const f = fixture();
  assert.throws(() => recall({ ...env, NODE_ENV: "production" }, f.fake));
  assert.throws(() => recall(env));
  assert.equal(await fixture("ailg-r").run(), 0);
  f.session.status = "Vacation";
  assert.equal(await f.run(), 0);
  f.session.status = "On";
  f.session.event.zoom_webinar_id = "";
  assert.equal(await f.run(), 0);
  assert.equal(f.calls.length, 0);
});

test("an ambiguous create never retries and alerts the desk once", async () => {
  const f = fixture();
  await f.run(now, async () => { throw Error("timeout"); });
  await f.run(now + 120000);
  assert.deepEqual(f.alerts, ["Kaitlyn not in room"]);
  assert.equal(f.session.kaitlyn_present, false);
  const control = await loadControl(f.db, day, async () => assert.fail(), new Date(now), { ...env,
    ACTIVECAMPAIGN_API_KEY: "fixture", ACTIVECAMPAIGN_API_URL: "https://fixture.invalid",
    AILG_L_PITCH_TAG: "ailg-l_pitch" });
  assert.equal(control?.view.disabled.booking, null);
  assert.equal(f.calls.length, 0);
});

test("only admin-confirmed configured links, once each, logged with the normal pitch", async () => {
  const f = fixture();
  await f.run();
  const share = (role: string, url = env.AILG_L_WORKBOOK_URL) => postLink(f.db, role, "ailg-l", day, "workbook",
    "Here's the workbook link: " + url, env, new Date(now), f.fake);
  await share("moderator");
  await share("admin", "https://other.invalid");
  assert.equal(f.posts.size, 0);
  assert.equal(await share("admin"), "Posted in Zoom chat.");
  await share("admin");
  await kaitlyn(bot, false, env, f.db, "ailg-l", f.fake);
  assert.equal(f.calls.filter(url => url.includes("send_chat")).length, 2);
  assert.ok(f.posts.get("workbook").posted_at);
  assert.match(f.posts.get("pitch").message, /book\/ailg-live/);
  assert.equal(await runPress(f.db, { id: "a", role: "admin" }, "challenge", day, "booking", null,
    async () => assert.fail(), () => assert.fail(), env), "Confirm the Zoom message first.");
});

test("Challenge permits admin preview and emergency removal without rollout flags", async () => {
  const off = { ...env, live_sends_enabled: "0" };
  assert.equal(canPreview("admin", "challenge", day), true);
  const f = fixture("challenge");
  await f.run();
  const press = (role: string) => runPress(f.db, { id: "admin", role }, "challenge", day, "remove", null,
    async () => assert.fail(), () => assert.fail(), off, {
      sender: async () => assert.fail(),
      bot: (id, remove, flags, store, event) => kaitlyn(id, remove, flags, store, event, f.fake),
    }, () => new Date(now));
  assert.equal(await press("moderator"), "Access denied.");
  assert.throws(() => recall({ ...off, RECALL_API_KEY: "" }, f.fake));
  assert.equal(await kaitlyn(bot, true, { ...off, RECALL_API_KEY: "" }, f.db, "challenge", f.fake), "failed");
  assert.equal(await press("admin"), "Kaitlyn removal requested.");
  assert.equal(f.session.kaitlyn_stopped, true);
  assert.match(f.calls.at(-1)!, /leave_call/);
});

test("a failed leave keeps status polling active", async () => {
  const f = fixture();
  await f.run();
  await assert.rejects(kaitlyn(bot, true, env, f.db, "ailg-l", async () => new Response(null, { status: 503 })));
  assert.equal(f.session.kaitlyn_stopped, false);
  assert.equal(f.session.kaitlyn_present, true);
  assert.equal(await f.run(now + 60000), 1);
});

test("configuration errors alert but leave the creation claim available", async () => {
  for (const invalid of [{ RECALL_API_KEY: " " }, { RECALL_WEBHOOK_SECRET: "" }, { KAITLYN_ZOOM_DESK_TS: "" },
    { RECALL_PANELIST_URLS: "{}" },
    { RECALL_PANELIST_URLS: '{"86531146094":"https://other.invalid/w/86531146094?tk=x"}' }, { RECALL_ZOOM_EMAIL: "bad" }]) {
    const f = fixture();
    await f.run(now, f.fake, { ...env, ...invalid });
    assert.equal(f.session.kaitlyn_claimed_at, null);
    assert.deepEqual(f.alerts, ["Kaitlyn not in room"]);
    assert.deepEqual(f.calls, []);
    await f.run(now + 60000);
    assert.equal(f.session.kaitlyn_bot_id, bot);
  }
});

test("a failed join never enables a chat-only pitch", async () => {
  const f = fixture("kai-live");
  await f.run(now, async () => { throw Error("timeout"); });
  const control = await loadControl(f.db, day, async () => assert.fail(), new Date(now), { ...env,
    KAI_CHECKOUT_URL: "https://example.invalid/checkout" }, "kai-live");
  assert.match(control!.view.disabled.booking!, /needs Kaitlyn/);
  assert.equal(f.posts.size, 0);
});

test("the Challenge desk confirms each day's booking link once, without any individual sends", async () => {
  const flags = { ...env, AILG_L_PITCH_TAG: "ailg-l_pitch", KAI_PITCH_TAG: "kail_pitch" };
  assert.equal(pitchTag("challenge", flags), null);
  const link = "https://join.bookmoreshowings.com/book/challenge?utm_content=chat";
  assert.deepEqual(controlPitch("challenge", flags), {
    title: "AI Realtor Challenge", label: "Send booking link", noun: "Booking", link, chatOnly: false,
  });
  for (const [date, term] of [["2027-01-11", "d1"], ["2027-01-12", "d2"]] as const) {
    const f = fixture("challenge");
    Object.assign(f.session, { session_date: date, session: term });
    await f.run();
    const control = await loadControl(f.db, date, async () => assert.fail(), new Date(now), flags, "challenge");
    assert.ok(control);
    const desk = await zoomDesk(f.db, "challenge", control.session, new Date(now), flags);
    const message = "Here’s the link to book your call: " + link + "&utm_term=" + term;
    assert.deepEqual(desk.links, [{ key: "pitch", label: "Send booking link", message }]);
    const press = (scope: string, role = "admin", op: "booking" | "rejoin" | "retryBooking" = "booking") =>
      runPress(f.db, { id: "desk", role }, "challenge", date, op, { scope, count: 1 },
        async () => assert.fail(), () => assert.fail(), flags,
        { sender: async () => assert.fail(), bot: async () => assert.fail(), send: f.fake }, () => new Date(now));
    assert.equal(await press(message, "moderator"), "Access denied.");
    for (const op of ["rejoin", "retryBooking"] as const) assert.equal(await press(message, "admin", op), "Individual sends are paused.");
    assert.match(await press(message + "x"), /Refresh/);
    assert.equal(f.posts.size, 0);
    assert.equal(await press(message), "Posted in Zoom chat.");
    assert.match(await press(message), /already requested/);
    assert.equal(f.calls.filter(url => url.includes("send_chat")).length, 1);
    assert.equal(f.posts.get("pitch").message, message);
  }
});

test("the Zoom-only pitch shortcut stays AILG-specific during its pause and KAI keeps checkout", async () => {
  for (const slug of ["ailg-l", "kai-live"] as const) {
    const f = fixture(slug);
    await f.run();
    const flags = { ...env, KAI_CHECKOUT_URL: "https://example.invalid/checkout" };
    const session = { bot, start: now, end: now + 10000, eventId: "live", day, directoryDay: undefined };
    const desk = await zoomDesk(f.db, slug, session, new Date(now), flags);
    const pitch = desk.links.find(link => link.key === "pitch");
    if (slug === "ailg-l") {
      assert.equal(pitch?.message, pitchMessage(slug, flags));
      assert.match(pitch!.message, /book\/ailg-live\?utm_content=chat$/);
    } else {
      assert.equal(pitch, undefined);
      assert.equal(pitchMessage(slug, flags), "Here’s the Katherine AI checkout link: " + flags.KAI_CHECKOUT_URL);
    }
  }
});

test("Challenge public bot checks stop at 9 PM on Day 1 and 8:30 PM on Day 2 in EST and EDT", async () => {
  for (const [start, end] of [
    ["2027-01-12T00:00Z", "2027-01-12T02:00Z"], ["2027-01-13T00:00Z", "2027-01-13T01:30Z"],
    ["2027-03-22T23:00Z", "2027-03-23T01:00Z"], ["2027-03-23T23:00Z", "2027-03-24T00:30Z"],
  ]) {
    const f = fixture("challenge");
    f.session.starts_at = new Date(start);
    f.session.ends_at = new Date(end);
    assert.equal(await f.run(Date.parse(start) - 600001), 0);
    assert.equal(await f.run(Date.parse(start) - 600000), 1);
    assert.equal(await f.run(Date.parse(end) - 1), 1);
    assert.equal(await f.run(Date.parse(end)), 0);
    assert.equal(f.alerts.length, 0);
  }
});
