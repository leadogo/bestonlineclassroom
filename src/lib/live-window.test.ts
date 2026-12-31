import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { parseRegisterBody } from "./registrants.ts";

Object.assign(process.env, {
  CRON_SECRET: "fixture", live_confirmation_enabled: "0",
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture",
});
const { db } = await import("./db.ts");
const { liveConsent, registerLive } = await import("./live-registration.ts");
const { syncLiveWindow } = await import("./live-window.ts");
const { GET } = await import("../app/api/cron/live-window/route.ts");

const ana = "ana+live@example.org", ben = "ben@example.org";
const first = "2027-01-05", later = "2027-01-19";
const hour = 3_600_000;

function fixture(t: TestContext) {
  const sessions = [
    { event_id: "live", session_date: first, starts_at: new Date(Date.now() - 49 * hour), status: "On" },
    { event_id: "live", session_date: later, starts_at: new Date(Date.now() + 14 * 24 * hour), status: "Moved" },
  ];
  const seats: { email: string | null; session_date: string }[] = [];
  const contacts = new Map([[ana, "11"], [ben, "12"]]);
  const tagged = new Set<string>();
  const calls: string[] = [], writes: unknown[] = [];
  const state = { date: first, down: false, late: false, gone: false, rate: 0, failedRead: false, race: false,
    deleted: false, clockStep: 0 };
  const send: typeof fetch = async (input, init) => {
    const { host, pathname, searchParams: q } = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = JSON.parse(String(init?.body ?? "{}"));
    const offset = Number(q.get("offset"));
    if (host === "db.invalid") {
      if (pathname.includes("/rpc/")) {
        const email = body.p_registration.email;
        const created = !seats.some(s => s.email === email && s.session_date === state.date);
        if (created) seats.push({ email, session_date: state.date });
        return Response.json([{ seat_id: "seat", seat_token: "abcdefghjkmn", created, ready: true,
          seat_date: state.date, starts_at: "2027-01-06T00:00Z", ends_at: "2027-01-06T02:00Z",
          day2_start: "2027-01-07T00:00Z", day2_end: "2027-01-07T01:30Z" }]);
      }
      assert.equal(method, "GET");
      if (pathname.endsWith("/live_sessions")) {
        assert.equal(q.get("event.slug"), "eq.ailg-l");
        assert.equal(q.get("event.join_mode"), "eq.zoom");
        assert.equal(q.has("status"), false);
        return Response.json(sessions.slice(offset, offset + 1));
      }
      assert.equal(pathname, "/rest/v1/registrants");
      assert.equal(q.get("event_id"), "eq.live");
      assert.equal(q.get("source"), "neq.test");
      if (state.failedRead) return Response.json({}, { status: 400 });
      const dates = q.get("session_date");
      const match = seats.filter(s => dates ? dates.includes(s.session_date) : q.get("email") === "eq." + s.email);
      return Response.json(match.slice(offset, offset + (state.clockStep ? 1000 : 1)));
    }
    assert.equal(host, "ac.invalid");
    if (state.clockStep) t.mock.timers.tick(state.clockStep);
    calls.push(method + " " + pathname);
    if (method !== "GET") writes.push(method === "DELETE" ? pathname : body);
    if (state.down) throw Error("outage");
    if (state.rate > 0) {
      state.rate--;
      return new Response(null, { status: 429 });
    }
    if (pathname === "/api/3/contacts") {
      if (q.has("tagid")) {
        assert.equal(q.get("tagid"), "525");
        const list = [...contacts].filter(([, id]) => tagged.has(id)).map(([email, id]) => ({ email, id }));
        return Response.json({ contacts: list.slice(offset, offset + 100) });
      }
      const email = q.get("email")!;
      const id = contacts.get(email);
      if (state.late) {
        state.late = false;
        return Response.json({ contacts: [] });
      }
      return id ? Response.json({ contacts: [{ email, id }] }) : new Response(null, { status: 404 });
    }
    if (method === "POST" && pathname === "/api/3/contactTags") {
      const id = body.contactTag.contact;
      if (tagged.has(id)) return new Response(null, { status: 422 });
      tagged.add(id);
      return Response.json({ contactTag: { id: "8" + id } });
    }
    if (method === "GET" && pathname.endsWith("/contactTags")) {
      if (state.race) seats.push({ email: ana, session_date: later });
      const id = pathname.split("/")[4];
      if (state.deleted) {
        contacts.delete(ana);
        return new Response(null, { status: 404 });
      }
      const other = { tag: "447", id: "999" };
      return Response.json({ contactTags: state.gone ? [other] : [other, { tag: "525", id: "8" + id }] });
    }
    if (method === "DELETE" && pathname.startsWith("/api/3/contactTags/8")) {
      tagged.delete(pathname.split("/").at(-1)!.slice(1));
      return new Response(null, { status: 404 });
    }
    throw Error("Unexpected API call");
  };
  t.mock.method(globalThis, "fetch", send);
  const tasks: (() => Promise<void>)[] = [];
  const signup = async (event = "ailg-l", email = ana) => {
    const parsed = parseRegisterBody({ first_name: "Ana", email, event, source: "site",
      registration_id: state.date === first ? "11111111-1111-4111-8111-111111111111" : "22222222-2222-4222-8222-222222222222" });
    assert.ok(parsed.ok);
    const consent = liveConsent({ consent_text: "OK", consent_version: "1", sms_consent: false })!;
    return registerLive(db(), parsed.input, consent, null, undefined, task => tasks.push(task));
  };
  return { sessions, seats, contacts, tagged, state, signup, tasks, calls, writes };
}

const attach = { contactTag: { contact: "11", tag: "525" } };
const run = () => syncLiveWindow({ dry: false });
const request = (query = "", secret = "fixture") => new Request("https://example.org/api/cron/live-window" + query,
  { headers: { authorization: "Bearer " + secret } });

test("FREA gets its seat before AC, a same-date retry queues nothing, a new date can tag again", async t => {
  const f = fixture(t);
  f.state.late = true;
  assert.equal((await (await f.signup()).json()).created, true);
  assert.equal((await (await f.signup()).json()).created, false);
  assert.equal(f.tasks.length, 1);
  assert.deepEqual(f.calls, []);
  await f.tasks.shift()!();
  assert.deepEqual(f.writes, [attach]);
  f.state.date = later;
  await f.signup();
  await f.tasks.shift()!(); // AC returns duplicate 422.
  assert.deepEqual(f.writes, [attach, attach]);
});

test("AC outage leaves the seat successful and an hourly run repairs the missing tag", async t => {
  const f = fixture(t);
  f.state.date = later;
  f.state.down = true;
  assert.equal((await f.signup()).status, 200);
  await f.tasks.shift()!();
  assert.deepEqual(f.writes, []);
  f.state.down = false;
  assert.equal((await run()).added, 1);
  assert.equal((await run()).added, 0);
  assert.deepEqual(f.writes, [attach]);
});

test("recorded, KAI, Challenge and test identities queue no window work", async t => {
  const f = fixture(t);
  assert.equal((await f.signup("ailg-r")).status, 404);
  await f.signup("kai-live");
  await f.signup("challenge", ben);
  await f.signup("ailg-l", "abc-test-sample@thefuturerealestateagent.com");
  assert.deepEqual(f.tasks, []);
  assert.deepEqual(f.calls, []);
});

test("latest registered start wins across pages, moved and cancelled dates use current starts_at", async t => {
  const f = fixture(t);
  f.seats.push({ email: ana, session_date: first }, { email: ana, session_date: later },
    { email: ben, session_date: first }, { email: null, session_date: later });
  f.tagged.add("11").add("12");
  assert.equal((await GET(request("", "wrong"))).status, 401);
  assert.equal((await GET(request("?dry=true"))).status, 400);
  assert.equal((await (await GET(request("?dry=1"))).json()).wouldRemove, 1);
  assert.deepEqual(f.writes, []);
  assert.equal((await (await GET(request())).json()).removed, 1);
  assert.deepEqual(f.writes, ["/api/3/contactTags/812"]);
  f.sessions[1].status = "Vacation";
  f.sessions[1].starts_at = new Date(Date.now() - 47 * hour);
  assert.equal((await run()).removed, 0);
  f.sessions[1].starts_at = new Date(Date.now() - 49 * hour);
  assert.equal((await run()).removed, 1);
  assert.equal((await run()).removed, 0);
  assert.deepEqual(f.writes, ["/api/3/contactTags/812", "/api/3/contactTags/811"]);
});

test("backfill is add-only, dedupes open emails and skips legacy and missing contacts", async t => {
  const f = fixture(t);
  f.seats.push({ email: ana, session_date: later }, { email: ana.toUpperCase(), session_date: later },
    { email: null, session_date: later }, { email: "missing@example.org", session_date: later },
    { email: ben, session_date: first });
  f.tagged.add("12");
  const dry = await syncLiveWindow({ dry: true, backfill: true });
  assert.equal(dry.wouldAdd, 1);
  assert.equal(dry.missing, 1);
  assert.deepEqual(f.writes, []);
  assert.equal((await syncLiveWindow({ dry: false, backfill: true })).added, 1);
  assert.deepEqual(f.writes, [attach]);
});

test("an AC retry, a disappeared tag, failed DB reads and a signup mid-sweep cannot cause a stale delete", async t => {
  const f = fixture(t);
  f.seats.push({ email: ana, session_date: first });
  f.tagged.add("11");
  f.state.rate = 1;
  f.state.gone = true;
  assert.equal((await run()).failed, 0);
  assert.equal(f.calls.length, 3);
  f.state.failedRead = true;
  assert.equal((await GET(request())).status, 503);
  f.state.failedRead = f.state.gone = false;
  f.state.race = true;
  assert.equal((await run()).removed, 0);
  assert.deepEqual(f.writes, []);
});

test("a contact deleted in AC while clearing is skipped without recreation", async t => {
  const f = fixture(t);
  f.seats.push({ email: ana, session_date: first });
  f.tagged.add("11");
  f.state.deleted = true;
  const result = await run();
  assert.equal(result.missing, 1);
  assert.equal(result.failed, 0);
  assert.deepEqual(f.writes, []);
});

test("at exactly start + 48 hours remove only the 525 association, even on page two of AC membership", async t => {
  const f = fixture(t);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  f.sessions[0].starts_at = new Date(now - 48 * hour);
  f.seats.push({ email: ana, session_date: first });
  f.contacts.clear();
  for (let i = 0; i < 100; i++) {
    f.contacts.set("sample" + i + "@example.org", String(100 + i));
    f.tagged.add(String(100 + i));
    f.seats.push({ email: "sample" + i + "@example.org", session_date: later });
  }
  f.contacts.set(ana, "11");
  f.tagged.add("11");
  assert.equal((await run()).removed, 1);
  assert.deepEqual(f.writes, ["/api/3/contactTags/811"]);
});

test("cron stops at 500 contacts even if none of the missing contacts can be tagged", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 60_000 });
  const f = fixture(t);
  f.state.clockStep = 250;
  for (let i = 0; i < 501; i++) f.seats.push({ email: i + "@example.org", session_date: later });
  const result = await run();
  assert.equal(result.truncated, true);
  assert.equal(result.missing, 500);
  assert.deepEqual(f.writes, []);
});
