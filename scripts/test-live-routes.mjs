// Run after next build. Only loopback fixtures, no inherited credentials.
import assert from "node:assert/strict";
import { isBlackoutNow } from "../src/lib/daily-schedule.ts";
import { accessToken } from "../src/lib/fast-start.ts";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const recorded = { video_url: "https://fixture.invalid/room.mp4", id: "rec", slug: "ailg-r", timezone: "America/New_York", start_time: "19:00", video_seconds: 8386, days: [] };
const encore = { ...recorded, title: "Katherine AI Masterclass", host_name: "William", id: "encore", slug: "kai-r", end_url: "https://fixture.invalid/expired", replay_hours: 0 };
const encoreToken = "abcdefghjkm8";
const event = { slug: "ailg-l", join_mode: "zoom", full_title: "Test title", short_name: "Live" };
const starts_at = "2027-01-06T00:00:00.000Z";
const ends_at = "2027-01-06T02:00:00.000Z";
const session_date = "2027-01-05";
const session = { event_id: "live", session_date, event, starts_at, ends_at };
const rid = "abcdef12-fabc-fabc-fabc-abcdef012345";
const alias = rid.replace("12345", "12346");
const recordedRid = rid.replace("12345", "12347");
const person = { email: "fixture@example.invalid", first_name: "Fixture" };
const evidence = { consent_at: "2027-01-01T00:00:00.000Z", consent_ip: "192.0.2.1",
  consent_user_agent: "Mozilla/5.0", consent_page_url: "https://thefuturerealestateagent.com/live-training" };
const attribution = { utm_campaign: "live", utm_content: "ad", variant: "a", fbclid: "fixture-click" };
const signup = { attribution, ...person, ...evidence, event: event.slug, session_date: "2027-08-11", registration_id: rid,
  consent_text: "Fixture", consent_version: "v1", sms_consent: false };
const token = "abcdefghjkmn";
const old = { ...person, id: "old", token, event: recorded, site_registration_id: recordedRid, session_date };
let seat = { ...person, id: "s", token: "abcdefghjkm2", event, site_registration_id: rid, session_date };
const kaiRid = rid.replace("12345", "12348");
const kaiAlias = rid.replace("12345", "12340");
const kai = { slug: "kai-live", join_mode: "zoom", full_title: "Katherine AI Live", short_name: "Katherine AI Live" };
const kaiSession = { event_id: "kai", event: kai, session_date: "2027-01-06",
  starts_at: "2027-01-07T00:00:00.000Z", ends_at: "2027-01-07T02:00:00.000Z" };
const kaiSeat = { ...person, id: "k", token: "abcdefghjkm3", event: kai, site_registration_id: kaiRid, session_date: kaiSession.session_date };
const challengeRid = rid.replace("12345", "22349");
const pair = { event_id: "challenge", title: "2-Day Challenge", short_name: "2-Day Challenge", seat_date: "2027-01-11",
  starts_at: "2027-01-12T00:00:00.000Z", ends_at: "2027-01-12T02:00:00.000Z",
  day2_start: "2027-01-13T00:00:00.000Z", day2_end: "2027-01-13T01:30:00.000Z" };
const challenge = { ...person, id: "c", token: "abcdefghjkm4", event: { slug: "challenge" },
  site_registration_id: challengeRid, session_date: pair.seat_date };
let created = false;
let expectedEvidence = evidence;
const started = Date.now();
let lastAnswer;
let noDates = false;
const requests = [];
const windowWrites = [];
const payments = new Map();
const recording = "https://fixture.public.blob.vercel-storage.com/videos/ailg-l/fixture.mp4";
const past = { ends_at: "2020-07-10T01:00:00Z", recording_url: recording };
let upload = past;
let liveUpload;
let liveBlocked = false;
let recordedOpened;
const hoursAgo = hours => new Date(Date.now() - hours * 3600000).toISOString();
let aliasCreated = false;
let failLookup = false;
let includeEncore = false;

const fixture = http.createServer(async (request, response) => {
  const { pathname, searchParams: q } = new URL(request.url, "http://localhost");
  const table = pathname.split("/").at(-1);
  // With AC configured the booking fixtures also check for background jobs.
  if (table === "claim_booking_ac") return response.end("[]");
  requests.push(table);
  const send = value => {
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify(value));
  };
  let text = "";
  for await (const chunk of request) text += chunk;
  if (request.method === "HEAD") {
    response.statusCode = 500; // Optional sale counts unavailable.
    return response.end();
  }
  switch (table) {
    case "contacts":
      assert.equal(request.method, "GET");
      assert.equal(q.get("email"), person.email);
      return send({ contacts: [{ id: "101", email: person.email }] });
    case "contactTags":
      assert.equal(request.method, "POST");
      windowWrites.push(JSON.parse(text));
      return send({ contactTag: { id: "102" } });
    case "purchases": {
      if (request.method === "POST") {
        const row = JSON.parse(text);
        if (payments.has(row.payment_id)) return send([]);
        payments.set(row.payment_id, row);
        return send([{ id: row.payment_id }]);
      }
      const row = payments.get(q.get("payment_id")?.slice(3));
      if (!row) return send([]);
      if (request.method === "GET") {
        if (q.get("select") === "status,refunded_at,registrant_id") return send([row]);
        assert.ok(q.get("select").includes("event:events!inner(slug,join_mode)"));
        if (failLookup) { response.statusCode = 400; return send({}); }
        return send([{ buyer: [old, seat].find(r => r.id === row.registrant_id) ?? null }]);
      }
      for (const [key, value] of q) {
        if (value === "is.null" && row[key] != null) return send([]);
        if (value.startsWith("eq.") && row[key] !== value.slice(3)) return send([]);
      }
      Object.assign(row, JSON.parse(text));
      return send([row]);
    }
    case "reminder_sends":
      assert.equal(request.method, "GET");
      return send([]);
    case "bookings": {
      const row = JSON.parse(text);
      assert.equal(q.get("on_conflict"), "source,external_id");
      if (row.event_id === "live") {
        assert.equal(row.call_time, "2027-01-07T17:00:00.000Z");
        assert.equal(row.event_slug, "iclosed-41272 (AILG)");
        assert.equal(row.registrant_id, seat.id);
        return send([]);
      }
      assert.equal(row.event_id, "challenge");
      assert.equal(row.registrant_id, "seat-" + row.session_date);
      return send([]);
    }
    case "events":
      if (q.get("slug") === "eq.ailg-l" && q.get("join_mode") === "eq.zoom") return send([{ id: "live" }]);
      if (q.get("slug") === "eq.challenge" && q.get("join_mode") === "eq.zoom") return send([{ id: "challenge" }]);
      if (["eq.ailg-l", "eq.kai-live"].includes(q.get("slug"))) return send([{ slug: q.get("slug").slice(3), join_mode: "zoom" }]);
      if (q.get("id") === "eq.encore") return send([encore]);
      if (q.get("id") === "eq.live") return send([{ slug: "ailg-l" }]);
      if (q.get("id") === "eq.rec") return send([{ slug: "ailg-r" }]);
      if (q.get("slug") === "eq.kai-r") return send([encore]);
      if (q.get("slug") === "eq.ailg-r") return send([recorded]);
      // The Zoom rows must stay outside recorded jobs. Include the encore for both outreach sweeps.
      return send([...(includeEncore ? [encore] : []), ...["ailg-l", "kai-live", "challenge", "future"].map(slug => ({ slug, join_mode: "zoom", timezone: "invalid" }))]);
    case "live_sessions":
      if (q.get("select") === "session_date,session,starts_at,ends_at,status,event:events!inner(slug)") {
        assert.equal(q.get("event.slug"), "in.(ailg-l,kai-live,challenge)");
        assert.equal(request.method, "GET");
        assert.equal(q.get("status"), "in.(On,Moved)");
        assert.equal(q.get("event.join_mode"), "eq.zoom");
        return send([{ ...session, status: "On", starts_at: "2099-01-06T00:00:00Z",
          ends_at: "2099-01-06T02:00:00Z", session_date: "2099-01-05" }]);
      }
      if (q.get("event_id") === "eq.live" && q.get("select") !== "ends_at,recording_url") {
        if (q.get("select") === "session_date,session") return send([session]);
        assert.equal(q.get("session_date"), "eq." + session_date);
        assert.equal(q.get("status"), "neq.Vacation");
        return send(liveUpload ? [liveUpload] : []);
      }
      if (q.get("event_id") === "eq.challenge" && q.get("select") === "session_date,session") {
        return send([{ session_date: "2027-01-12", session: "d2", starts_at: pair.day2_start },
          { session_date: pair.seat_date, session: "d1", starts_at: pair.starts_at }]);
      }
      if (q.get("select")?.includes("kaitlyn_stopped")) return send([]);
      if (q.get("select") === "ends_at,recording_url") {
        assert.equal(q.get("event_id"), "eq.live");
        assert.equal(q.get("session_date"), "eq.2020-07-09");
        return send(upload ? [upload] : []);
      }
      if (q.get("event.slug") === "eq.kai-live") {
        if (q.get("session_date") === "eq.2027-01-07") return send([]);
        if (q.has("session_date")) assert.equal(q.get("session_date"), "eq." + kaiSession.session_date);
        else assert.match(q.get("starts_at"), /^gt\./);
        return send([kaiSession]);
      }
      assert.equal(q.get("event.slug"), "eq.ailg-l");
      if (q.has("session_date")) {
        assert.equal(q.get("session_date"), "eq." + session_date);
        assert.equal(q.has("starts_at"), false);
      } else {
        assert.match(q.get("starts_at"), /^gt\./);
      }
      assert.equal(q.has("ends_at"), false);
      return send(noDates ? [] : [session]);
    case "attendance": return send([]);
    case "save_live_answer": {
      const { p_token, p_want } = JSON.parse(text);
      if (p_token !== seat.token) return send(false);
      lastAnswer = p_want;
      return send(true);
    }
    case "challenge_pair":
      assert.ok([null, pair.seat_date].includes(JSON.parse(text).p_date));
      return send([pair]);
    case "challenge_register_live": {
      const { p_registration: row } = JSON.parse(text);
      assert.equal(row.site_registration_id, challengeRid);
      assert.ok(row.day2_token && row.day2_token !== row.token);
      assert.equal(row.session_date, undefined);
      return send([{ ...pair, seat_id: challenge.id, seat_token: challenge.token, created: true,
        day2_id: "c2", day2_created: true, ready: false, day2_ready: false }]);
    }
    case "challenge_save_live_answer":
      return send(JSON.parse(text).p_token === challenge.token);
    case "kai_save_live_answer":
      return send(JSON.parse(text).p_token === kaiSeat.token);
    case "kai_register_live": {
      const { p_registration: row } = JSON.parse(text);
      assert.equal(row.site_registration_id, kaiRid);
      assert.equal(row.session_date, undefined);
      return send([{ ...kaiSession, seat_id: kaiSeat.id, seat_token: kaiSeat.token, created: true, ready: false,
        seat_date: kaiSession.session_date, title: kai.full_title, short_name: kai.short_name }]);
    }
    case "register_live": {
      if (noDates) return send([]);
      const { p_registration: row } = JSON.parse(text);
      assert.equal(row.session_date, undefined);
      assert.equal(row.sms_consent, false);
      for (const [key, value] of Object.entries(expectedEvidence)) assert.equal(row[key], value);
      const received = Date.parse(row.consent_received_at);
      assert.ok(started <= received && received <= Date.now());
      if (created && row.site_registration_id === alias) aliasCreated = true;
      if (!created) seat = { ...seat, ...row };
      send([{ seat_id: seat.id, seat_token: seat.token, created: !created, ready: false,
        seat_date: session_date, starts_at, ends_at, title: event.full_title, short_name: event.short_name }]);
      created = true;
      return;
    }
    case "live_registration_aliases":
      if (q.get("site_registration_id") === "eq." + kaiAlias) return send([{ registrant_id: "k" }]);
      if (failLookup) { response.statusCode = 400; return send({}); }
      return send(aliasCreated && q.get("site_registration_id") === "eq." + alias ? [{ registrant_id: seat.id }] : []);
    case "blocked_ips": return send([]);
    case "link_clicks": return send([]);
    case "ailgr_off_days":
    case "live_directory_alerts": return send([]);
    case "simulated_messages":
      assert.equal(q.get("event_id"), "eq.encore");
      return send([]);
    case "registrants":
      if (q.get("event_id") === "eq.live" && q.get("select") === "id") return send([{ id: seat.id }]);
      if (q.get("token") === "eq." + seat.token && q.get("select")?.includes("event:events(*)")) {
        return send([{ ...seat, event_id: "live", blocked_at: liveBlocked ? starts_at : null, replay_opened_at: hoursAgo(1),
          event: { ...event, title: "Test", video_url: null, replay_hours: 72 } }]);
      }
      if (recordedOpened && q.get("token") === "eq." + token) {
        return send([{ ...old, session_date: "2020-07-09", replay_opened_at: recordedOpened, event: { ...recorded, replay_hours: 72 } }]);
      }
      if (q.get("event_id") === "eq.challenge" && q.has("session_date") && q.get("select") === "id") {
        assert.equal(q.get("email"), "eq." + person.email);
        return send([{ id: "seat-" + q.get("session_date").slice(3) }]);
      }
      if (request.method === "POST") {
        const guest = JSON.parse(text);
        assert.equal(guest.event_id, "encore");
        return send({ ...guest, id: "guest", token: encoreToken });
      }
      if (q.get("event_id") === "eq.encore") return send([{ id: "encore", token: encoreToken }]);
      if (q.get("token") === "eq." + encoreToken) return send([{ ...old, event_id: "encore", event: encore, token: encoreToken }]);
      if (q.get("site_registration_id") === "eq." + challengeRid || q.get("token") === "eq." + challenge.token) return send([challenge]);
      if (q.get("site_registration_id") === "eq." + kaiRid || q.get("token") === "eq." + kaiSeat.token ||
          (q.get("id") === "eq.k" && ["in.(ailg-l,kai-live)", "in.(ailg-l,kai-live,challenge)"].includes(q.get("event.slug")))) return send([kaiSeat]);
      if (q.get("select") === "first_name,email,session_date,event_id") {
        if (q.get("id") === "eq.s") return send([{ ...person, event_id: "live", session_date: "2020-07-09" }]);
        if (q.get("id") === "eq.old") return send([{ ...person, event_id: "rec", session_date: "2020-07-09" }]);
      }
      if (q.get("event_id") === "eq.rec" || q.get("token") === "eq." + token || q.get("site_registration_id") === "eq." + recordedRid) return send([old]);
      if (q.get("site_registration_id") === "eq." + rid || (q.get("id") === "eq.s" && ["eq.ailg-l", "in.(ailg-l,kai-live)", "in.(ailg-l,kai-live,challenge)"].includes(q.get("event.slug")))) return send([seat]);
      return send([]);
    default: throw Error("Unexpected database request " + table);
  }
});

async function testRoutes() {
  noDates = created = aliasCreated = false;
  payments.clear();
  const port = Number(process.env.ROUTES_TEST_PORT || 3196);
  const base = "http://127.0.0.1:" + port + "/api/";
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: {
      PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", REGISTER_SECRET: "fixture", PREVIEW_KEY: "test-room", CRON_SECRET: "fixture",
      SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port, SUPABASE_SERVICE_ROLE_KEY: "fixture",
      ACTIVECAMPAIGN_API_URL: "http://127.0.0.1:" + fixture.address().port, ACTIVECAMPAIGN_API_KEY: "fixture",
      FAST_START_SECRET: "fixture", VIP_WELCOME_ON: "0", ZOOM_ACCOUNT_ID: "", ZOOM_CLIENT_ID: "", ZOOM_CLIENT_SECRET: "",
    },
    stdio: "ignore",
  });
  const exited = once(child, "exit");
  async function call(path, body, status = 200, authorized = true) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET", body: body ? JSON.stringify(body) : undefined,
      headers: { "content-type": "application/json", authorization: authorized ? "Bearer fixture" : "Bearer wrong" },
    });
    assert.equal(res.status, status, path.split("?")[0]);
    return res.text();
  }
  const next = "live/next?event=ailg-l";
  const answer = "live/answer";
  const status = "registrants/status?rid=";
  const cron = "cron/live-zoom";
  const purchase = "registrants/purchase";
  async function access(paymentId) {
    return JSON.parse(await call("fast-start/access", { t: accessToken(paymentId, "fixture") }));
  }
  async function checkPayment(id, expected) {
    const payment = { payment_id: "payment_" + id, product: "katherine_starter_kit" };
    const sale = { ...payment, status: "succeeded", rid: id, amount: 9.97, currency: "USD" };
    const refund = { ...payment, status: "refunded" };
    const buyer = { first_name: person.first_name, email: person.email, utm_campaign: null, utm_content: null, variant: null, fbclid: null };
    // The Slack and Hyros payload must retain the live buyer's ad on both sale and refund.
    if (expected === seat) Object.assign(buyer, attribution);
    const extra = expected === seat ? { event: event.slug } : {};
    if (id === alias) {
      failLookup = true;
      await call(purchase, sale, 500);
      assert.equal(payments.has(payment.payment_id), false);
      failLookup = false;
    }
    assert.equal(await call(purchase, sale), JSON.stringify({ ok: true, registrant: true, first: true, buyer, stats: null, ...extra }));
    const stored = payments.get(payment.payment_id);
    assert.equal(stored.registrant_id, expected.id);
    assert.equal(stored.site_registration_id, id);
    const kit = await access(payment.payment_id);
    assert.equal(kit.status, "active");
    assert.equal(kit.event, expected === seat ? "ailg-l" : "ailg-r");
    if (expected === seat) {
      assert.deepEqual(kit.recording, { available_at: "2020-07-10T04:00:00.000Z", url: recording });
      upload = { ...past, recording_url: null };
      assert.deepEqual((await access(payment.payment_id)).recording, { ...kit.recording, url: null });
      upload = { ...past, ends_at: "2099-01-06T02:00:00Z" };
      assert.equal((await access(payment.payment_id)).recording.url, null);
      upload = null;
      assert.deepEqual((await access(payment.payment_id)).recording, { available_at: null, url: null });
      upload = past;
    } else {
      assert.deepEqual(kit.recording, { available_at: "2020-07-10T04:19:46.000Z", url: recorded.video_url });
    }
    if (id === alias) {
      failLookup = true;
      await call(purchase, refund, 500);
      assert.equal(stored.refund_announced_at, undefined);
      failLookup = false;
    }
    assert.equal(await call(purchase, refund), JSON.stringify({ ok: true, first: true, buyer, stats: null, ...extra }));
    assert.equal(await call(purchase, refund), JSON.stringify({ ok: true, first: false, buyer: null, stats: null, ...extra }));
    assert.equal(JSON.parse(await call(purchase, sale)).first, false);
    assert.equal(stored.status, "refunded");
    assert.deepEqual(await access(payment.payment_id), { status: "refunded" });
  }
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error("Next server exited early");
      if (await fetch(base + next).catch(() => null)) break;
      await delay(100);
    }
    requests.length = 0;
    for (const [path, body] of [[next], ["live/upcoming"], ["register", signup], [answer, signup], [status + rid], [purchase, signup], [cron], ["cron/kaitlyn-zoom"], ["cron/live-directory"]]) {
      await call(path, body, 401, false);
    }
    assert.deepEqual(requests, []);
    await call("live/vip", { action: "ready" }, 401, false);
    for (const body of ["{", "null", "[]", "false"]) {
      const response = await fetch(base + "live/vip", { method: "POST", body,
        headers: { authorization: "Bearer fixture", "content-type": "application/json" } });
      assert.equal(response.status, 400);
    }
    assert.deepEqual(requests, []);
    await call("bookings", { event: "challenge" }, 401, false);
    await call("bookings", { event: "challenge" }, 400);
    for (const [booked_at, expected] of [["2026-12-29T01:00:00Z", "d1"], ["2027-01-13T01:00:00Z", "d2"]]) {
      const entry = { external_id: "test", email: person.email, booked_at };
      const result = JSON.parse(await call("bookings", { event: "challenge", bookings: [entry] }));
      assert.equal(result.results[0].utm_term, expected);
    }
    await call("bookings", { event: "kai-live", bookings: [] }, 404);
    const booking = { external_id: "live", email: person.email, booked_at: "2027-01-06T01:30:00Z",
      call_time: "2027-01-07T12:00:00-05:00", event_slug: "iclosed-41272 (AILG)" };
    for (const event of ["ailg-l", "ailg-live"]) {
      const imported = JSON.parse(await call("bookings", { event, bookings: [booking] }));
      assert.equal(imported.matched, 1);
      assert.equal(imported.results[0].event_key, "ailg-l");
    }
    for (const day of [1, 2]) {
      const entry = { external_id: "call-" + day, email: person.email, booked_at: "2027-01-13T01:00:00Z", utm_term: "d" + day };
      const result = JSON.parse(await call("bookings", { event: "challenge", bookings: [entry] }));
      assert.equal(result.matched, 1);
      assert.deepEqual(result.results[0], { external_id: entry.external_id, session_date: "2027-01-1" + day, matched: true,
        status: "scheduled", event_key: "challenge", utm_term: "d" + day, label: "AI Realtor Challenge · Day " + day });
    }
    requests.length = 0;
    await call("webhooks/recall", { event: "participant_events.chat_message" }, 503);
    assert.equal(JSON.parse(await call("cron/kaitlyn-zoom")).checked, 0);
    assert.deepEqual(JSON.parse(await call("live/upcoming")), { events: [{
      event: "ailg-l", status: "On", session_date: "2099-01-05",
      session_start_iso: "2099-01-06T00:00:00.000Z", session_end_iso: "2099-01-06T02:00:00.000Z",
    }] });
    await call("cron/live-directory", null, 503);
    await call("cron/live-directory?now=1", {}, 401, false);
    await call("cron/live-directory", {}, 400);
    await call("cron/live-directory?now=1&dry=true", {}, 400);
    await call("cron/live-directory?now=1&dryRun=1", {}, 400);
    await call("cron/live-directory?now=1&dry=1", {}, 503);
    assert.deepEqual(requests, ["live_sessions", "live_sessions"]);
    {
      const challengeSignup = { ...signup, event: "challenge", registration_id: challengeRid };
      const challengeNext = "live/next?event=challenge";
      const survey = { token: challenge.token, want: "learn_ai" };
      {
        const booking = JSON.parse(await call("register", challengeSignup));
        assert.equal(booking.created, true);
        assert.equal(booking.replay_url, "");
        assert.equal(booking.join_url, "https://join.bookmoreshowings.com/" + challenge.token);
        for (const row of [booking, JSON.parse(await call(challengeNext)), JSON.parse(await call(status + challengeRid)),
          JSON.parse(await call("registrants/status?token=" + challenge.token))]) {
          assert.equal(row.title, "AI Realtor Challenge");
          assert.equal(row.short_name, "AI Realtor Challenge");
          assert.equal(row.session_start_iso, pair.starts_at);
          assert.equal(row.day2_start_iso, pair.day2_start);
          assert.equal(row.day2_end_iso, pair.day2_end);
        }
        await call(answer, survey, 204);
      }
      await call("live/next?event=unknown", null, 404);
      await call("register", { ...signup, event: "unknown" }, 404);
      const body = { ...signup, event: kai.slug, registration_id: kaiRid };
      const paths = [status + kaiRid, "registrants/status?token=" + kaiSeat.token, status + kaiAlias];
      const kaiNext = "live/next?event=kai-live";
      {
        const details = JSON.parse(await call(kaiNext));
        assert.equal(details.event, kai.slug);
        assert.equal(details.session_date, kaiSession.session_date);
        const checkoutDate = kaiNext + "&date=" + kaiSession.session_date;
        assert.deepEqual(JSON.parse(await call(checkoutDate)), details);
        await call(checkoutDate, null, 401, false);
        await call(kaiNext + "&date=invalid", null, 400);
        await call(kaiNext + "&date=2027-01-07", null, 404);
        assert.equal(JSON.parse(await call(next + "&date=ignored")).event, "ailg-l");
        await call("register", { ...body, consent_text: "" }, 422);
        const result = JSON.parse(await call("register", body));
        assert.equal(result.created, true);
        assert.equal(result.session_start_iso, kaiSession.starts_at);
        assert.equal(result.join_url, "https://join.bookmoreshowings.com/" + kaiSeat.token);
        assert.equal(result.replay_url, "");
        assert.equal(result.zoom, "pending");
        for (const path of paths) {
          const row = JSON.parse(await call(path));
          assert.equal(row.site_registration_id, path.endsWith(kaiAlias) ? kaiAlias : kaiRid);
          assert.equal(row.title, kai.full_title);
          assert.equal(row.event, kai.slug);
          assert.equal(row.join_url, result.join_url);
          assert.equal(row.session_start_iso, kaiSession.starts_at);
        }
        await call(answer, { token: kaiSeat.token, want: "buyers" }, 204);
      }
      assert.deepEqual(JSON.parse(await call(next)), { event: event.slug, title: event.full_title,
        short_name: event.short_name, session_date, session_start_iso: starts_at, session_end_iso: ends_at });
      await call("register", { ...signup, sms_consent: null }, 422);
      expectedEvidence = { ...evidence, consent_ip: null };
      const first = JSON.parse(await call("register", { ...signup, consent_ip: "bad", consent_received_at: "2000-01-01",
        consent_page_url: evidence.consent_page_url + "?token=secret#private" }));
      expectedEvidence = evidence;
      assert.equal("consent_received_at" in first, false);
      for (const key of Object.keys(evidence)) assert.equal(key in first, false);
      assert.equal(first.created, true);
      assert.equal(first.zoom, "pending");
      assert.equal(first.session_date, session_date);
      assert.deepEqual(JSON.parse(await call("register", signup)), { ...first, created: false });
      assert.deepEqual(JSON.parse(await call("register", { ...signup, registration_id: alias })), { ...first, created: false });
      for (let i = 0; !windowWrites.length && i < 50; i++) await delay(50);
      assert.deepEqual(windowWrites, [{ contactTag: { contact: "101", tag: "525" } }]);
      await checkPayment(alias, seat);
      await checkPayment(rid, seat);
      const live = JSON.parse(await call(status + rid));
      for (const key of Object.keys(evidence)) assert.equal(key in live, false);
      assert.deepEqual(JSON.parse(await call(status + alias)), { ...live, site_registration_id: alias });
      assert.equal(live.event, event.slug);
      assert.equal(live.session_start_iso, starts_at);
      assert.equal(live.join_url, "https://join.bookmoreshowings.com/" + seat.token);
      assert.equal(live.join_url, first.join_url);
      assert.equal(first.replay_url, "https://bestonlineclassroom.com/replay/" + seat.token);
      const replay = "video?kind=replay&token=" + seat.token;
      const page = async () => (await fetch(new URL(new URL(first.replay_url).pathname, base))).text();
      await call(replay, null, 403);
      liveUpload = { starts_at: hoursAgo(1), ends_at: hoursAgo(-1), recording_url: recording };
      await call(replay, null, 403);
      assert.match(await page(), /Your replay opens after the session/);
      liveUpload = { starts_at: hoursAgo(47), ends_at: hoursAgo(45), recording_url: null };
      await call(replay, null, 403);
      assert.match(await page(), /being prepared/);
      liveUpload.recording_url = recording;
      assert.deepEqual(JSON.parse(await call(replay)), { url: recording });
      const open = await page();
      assert.match(open, /Replay access ends 48 hours/);
      assert.ok(!open.includes(recording));
      liveBlocked = true;
      await call(replay, null, 403);
      liveBlocked = false;
      liveUpload.starts_at = hoursAgo(49);
      await call(replay, null, 410);
      await call("video?token=" + seat.token, null, 403);
      assert.match(await page(), /48-hour replay window has closed/);
      await call(answer, { token: seat.token, want: "nope" }, 422);
      await call(answer, { token, want: "buyers" }, 404);
      for (const want of ["buyers", "listings"]) await call(answer, { token: seat.token, want }, 204);
      assert.equal(lastAnswer, "listings");
      assert.equal(JSON.parse(await call(cron)).skipped, "Zoom not configured");
      noDates = true;
      await call(next, null, 404);
      await call("register", signup, 404);
    }
    const registration = JSON.parse(await call("register", { ...person, event: "kai-r" }));
    assert.equal(registration.token, encoreToken);
    assert.equal(registration.replay_url, "");
    const guest = JSON.parse(await call("guest", { slug: "kai-r", session_date, first_name: "Ada" }));
    assert.equal(guest.token, encoreToken);
    await call("registrants/send-link", { token: encoreToken }, 404);
    assert.deepEqual(JSON.parse(await call("simulated?event=kai-r")), { rows: [] });
    await call("video?at=0&token=" + encoreToken, null, 403);
    const entry = await fetch(new URL("/w/kai-r", base));
    assert.equal(entry.status, 200);
    const html = await entry.text();
    if (!isBlackoutNow()) {
      assert.match(html, />Recording<\/p>/);
      const room = await fetch(new URL("/j/" + encoreToken + "?at=3711&key=test-room", base));
      assert.equal(room.status, 200);
      assert.match(await room.text(), /Recording · Katherine AI Masterclass/);
    }
    await call("video?kind=replay&token=" + encoreToken, null, 410);
    await call("video?token=" + encoreToken, null, 403);
    assert.equal(JSON.parse(await call("video?kind=replay&token=" + token)).url, recorded.video_url);
    recordedOpened = hoursAgo(71);
    assert.equal(JSON.parse(await call("video?kind=replay&token=" + token)).url, recorded.video_url);
    const recordedPage = async () => (await fetch(new URL("/replay/" + token, base))).text();
    assert.match(await recordedPage(), /Bonuses reserved for 72 hours/);
    recordedOpened = hoursAgo(73);
    await call("video?kind=replay&token=" + token, null, 410);
    assert.match(await recordedPage(), /72 hours after you first opened it/);
    recordedOpened = undefined;
    const expired = await fetch(new URL("/replay/" + encoreToken, base));
    assert.equal(expired.status, 200);
    assert.match(await expired.text(), /There is no replay for this masterclass/);
    await checkPayment(recordedRid, old);
    await call(status + rid.replace("12345", "12349"), null, 404);
    const body = await call("register", { ...person, event: "ailg-r", session_date, registration_id: recordedRid });
    assert.equal(body, JSON.stringify({
      registrant_id: "old", token, join_url: "https://bestonlineclassroom.com/j/" + token,
      replay_url: "https://bestonlineclassroom.com/replay/" + token,
      session_date, session_start_iso: starts_at, session_end_iso: "2027-01-06T02:19:46.000Z",
    }));
    for (const path of [status + recordedRid, "registrants/status?token=" + token]) {
      assert.equal(await call(path), JSON.stringify({ token, site_registration_id: recordedRid, session_date,
        first_name: person.first_name, email: person.email, pin: "", attended: false, seconds_watched: 0, flags: {} }));
    }
    for (const [name, field] of Object.entries({
      outcomes: "planned", reminders: "planned", "night-report": "report",
      "open-link-report": "lines", "kaitlyn-digest": "report", canary: "report",
    })) {
      requests.length = 0;
      includeEncore = name === "reminders" || name === "outcomes";
      const result = JSON.parse(await call("cron/" + name + "?dry=1&force=1"));
      assert.deepEqual(result[field], [], name);
      assert.deepEqual(requests, name === "reminders" ? ["ailgr_off_days", "events"] : ["events"], name);
    }
    assert.equal(windowWrites.length, 1);
    console.log("Live and recorded APIs passed without rollout flags");
  } finally {
    child.kill();
    await exited;
  }
}

fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
try {
  await testRoutes();
} finally {
  fixture.close();
}
