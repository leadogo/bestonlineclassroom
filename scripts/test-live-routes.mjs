// Run after next build. Only loopback fixtures, no inherited credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const recorded = { id: "rec", slug: "ailg-r", timezone: "America/New_York", start_time: "19:00", video_seconds: 8386, days: [] };
const event = { slug: "ailg-l", full_title: "Test title", short_name: "Live" };
const starts_at = "2027-01-06T00:00:00.000Z";
const ends_at = "2027-01-06T02:00:00.000Z";
const session_date = "2027-01-05";
const session = { event_id: "live", session_date, event, starts_at, ends_at };
const rid = "abcdef12-fabc-fabc-fabc-abcdef012345";
const alias = rid.replace("12345", "12346");
const recordedRid = rid.replace("12345", "12347");
const person = { email: "fixture@example.invalid", first_name: "Fixture" };
const signup = { ...person, event: event.slug, session_date: "2027-08-11", registration_id: rid,
  consent_text: "Fixture", consent_version: "v1", sms_consent: false };
const token = "abcdefghjkmn";
const old = { ...person, id: "old", token, event: recorded, site_registration_id: recordedRid, session_date };
let seat = { ...person, id: "s", token: "abcdefghjkm2", event, site_registration_id: rid, session_date };
let created = false;
let lastAnswer;
let noDates = false;
const requests = [];
const payments = new Map();
let aliasCreated = false;
let failLookup = false;

const fixture = http.createServer(async (request, response) => {
  const { pathname, searchParams: q } = new URL(request.url, "http://localhost");
  const table = pathname.split("/").at(-1);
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
        assert.match(q.get("select"), /buyer:registrants\(.*event:events!inner\(slug\)/);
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
    case "events":
      if (q.get("slug") === "eq.ailg-r") return send([recorded]);
      // No valid room schedule. Any cron that tries to use it fails this test.
      return send(["ailg-l", "kai-live", "challenge", "future"].map(slug => ({ slug, join_mode: "zoom", timezone: "invalid" })));
    case "live_sessions": return send(noDates ? [] : [session]);
    case "attendance": return send([]);
    case "save_live_answer": {
      const { p_token, p_want } = JSON.parse(text);
      if (p_token !== seat.token) return send(false);
      lastAnswer = p_want;
      return send(true);
    }
    case "register_live": {
      if (noDates) return send([]);
      const { p_registration: row } = JSON.parse(text);
      assert.equal(row.session_date, undefined);
      assert.equal(row.sms_consent, false);
      if (created && row.site_registration_id === alias) aliasCreated = true;
      if (!created) seat = { ...seat, ...row };
      send([{ seat_id: seat.id, seat_token: seat.token, created: !created, ready: false,
        seat_date: session_date, starts_at, ends_at, title: event.full_title, short_name: event.short_name }]);
      created = true;
      return;
    }
    case "live_registration_aliases":
      if (failLookup) { response.statusCode = 400; return send({}); }
      return send(aliasCreated && q.get("site_registration_id") === "eq." + alias ? [{ registrant_id: seat.id }] : []);
    case "registrants":
      if (q.get("event_id") === "eq.rec" || q.get("token") === "eq." + token || q.get("site_registration_id") === "eq." + recordedRid) return send([old]);
      if (q.get("site_registration_id") === "eq." + rid || (q.get("id") === "eq.s" && q.get("event.slug") === "eq.ailg-l")) return send([seat]);
      return send([]);
    default: throw Error("Unexpected database request");
  }
});

async function testRoutes(on) {
  const port = on ? 3196 : 3195;
  const base = "http://127.0.0.1:" + port + "/api/";
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: {
      PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", REGISTER_SECRET: "fixture", CRON_SECRET: "fixture",
      SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port, SUPABASE_SERVICE_ROLE_KEY: "fixture",
      VIP_WELCOME_ON: "0", live_events_enabled: on ? "1" : "0", ZOOM_ACCOUNT_ID: "", ZOOM_CLIENT_ID: "", ZOOM_CLIENT_SECRET: "",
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
  async function checkPayment(id, expected) {
    const payment = { payment_id: "payment_" + id + on, product: "katherine_starter_kit" };
    const sale = { ...payment, status: "succeeded", rid: id, amount: 9.97, currency: "USD" };
    const refund = { ...payment, status: "refunded" };
    const buyer = { first_name: person.first_name, email: person.email, utm_campaign: null, utm_content: null, variant: null, fbclid: null };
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
  }
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error("Next server exited early");
      if (await fetch(base + next).catch(() => null)) break;
      await delay(100);
    }
    requests.length = 0;
    for (const [path, body] of [[next], ["register", signup], [answer, signup], [status + rid], [purchase, signup], [cron]]) {
      await call(path, body, 401, false);
    }
    assert.deepEqual(requests, []);
    if (!on) {
      for (const [path, body] of [[next], ["register", signup], [answer, signup]]) {
        assert.equal(await call(path, body, 503), '{"error":"live events are off"}');
      }
      assert.equal(JSON.parse(await call(cron)).skipped, "live events are off");
      assert.deepEqual(requests, []);
      await call(status + rid, null, 503);
      assert.deepEqual(requests, ["registrants"]);
    } else {
      await call("live/next?event=challenge", null, 404);
      assert.deepEqual(JSON.parse(await call(next)), { event: event.slug, title: event.full_title,
        short_name: event.short_name, session_date, session_start_iso: starts_at, session_end_iso: ends_at });
      await call("register", { ...signup, sms_consent: null }, 422);
      const first = JSON.parse(await call("register", signup));
      assert.equal(first.zoom, "pending");
      assert.equal(first.session_date, session_date);
      assert.deepEqual(JSON.parse(await call("register", signup)), first);
      assert.deepEqual(JSON.parse(await call("register", { ...signup, registration_id: alias })), first);
      await checkPayment(alias, seat);
      await checkPayment(rid, seat);
      const live = JSON.parse(await call(status + rid));
      assert.deepEqual(JSON.parse(await call(status + alias)), { ...live, site_registration_id: alias });
      assert.equal(live.event, event.slug);
      assert.equal(live.session_start_iso, starts_at);
      assert.equal(live.join_url, "https://join.bookmoreshowings.com/" + seat.token);
      assert.equal(live.join_url, first.join_url);
      assert.equal(first.replay_url, "");
      await call(answer, { token: seat.token, want: "nope" }, 422);
      await call(answer, { token, want: "buyers" }, 404);
      for (const want of ["buyers", "listings"]) await call(answer, { token: seat.token, want }, 204);
      assert.equal(lastAnswer, "listings");
      assert.equal(JSON.parse(await call(cron)).skipped, "Zoom not configured");
      noDates = true;
      await call(next, null, 404);
      await call("register", signup, 404);
    }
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
      const result = JSON.parse(await call("cron/" + name + "?dry=1&force=1"));
      assert.deepEqual(result[field], [], name);
      assert.deepEqual(requests, ["events"], name);
    }
    console.log("Registration, purchase, refund, status, answer, next and cron checks passed with live events " + (on ? "on" : "off"));
  } finally {
    child.kill();
    await exited;
  }
}

fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
try {
  await testRoutes(false);
  await testRoutes(true);
} finally {
  fixture.close();
}
