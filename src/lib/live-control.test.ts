import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { loadControl, canPreview, type Confirmation, type Operation, type Result } from "./live-control.ts";
import { runPress, kaitlyn, tagSender } from "./live-dispatch.ts";
import { pollDelay, pollRoom } from "./live-control-poll.ts";

const env = {};
const configured = {
  ...env, live_sends_enabled: "1", live_rejoin_enabled: "1",
  ACTIVECAMPAIGN_API_KEY: "fixture", ACTIVECAMPAIGN_API_URL: "https://fixture.invalid",
  AILG_L_PITCH_TAG: "ailg-l_pitch", AILG_L_REJOIN_TAG: "ailg-l_resend_join", RECALL_API_KEY: "fixture",
};
const date = "2027-01-05";
const start = Date.parse("2027-01-06T00:00:00Z");
const at = (seconds: number) => new Date(start + seconds * 1000);
const session = {
  kaitlyn_bot_id: "11111111-2222-3333-4444-555555555555",
  event_id: "live", session_date: date, starts_at: at(0), ends_at: at(7200),
  event: { slug: "ailg-l", full_title: "AILG Live", short_name: "Live" },
};
const visit = (participant_key: string, registrant_id: string | null, kind: string, second: number, event_ts = second) =>
  ({ participant_key, registrant_id, kind, occurred_at: second, event_ts, received_at: at(second + 1) });
const seats = ["a", "b", "c", "blocked", "stopped", "no-consent", "invalid"].map((id, i) => ({
  id, token: "abcdefghjkmn", email: id + "@example.invalid", phone: id === "invalid" ? null : id === "stopped" ? "(403) 555-0123" : "403555010" + i,
  sms_consent: id !== "no-consent", blocked_at: id === "blocked" ? at(0) : null,
}));

function fixture(events: ReturnType<typeof visit>[] | null, sessions: unknown[] = [session], people = seats) {
  const history: { action: string; retry: boolean; confirmed: number; chat: string | null;
    results: { registrant_id: string; result: Result | null }[] }[] = [];
  const clock = { elapsed: 0 };
  const sent: string[] = [], bot: boolean[] = [], jobs: (() => Promise<void>)[] = [];
  const requests: { method: string; table: string; q: URLSearchParams }[] = [];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    const table = pathname.split("/").at(-1)!;
    requests.push({ method: init?.method ?? "GET", table, q });
    const from = Number(q.get("offset"));
    const page = (rows: unknown[]) => Response.json(rows.slice(from, from + 2));
    switch (table) {
      case "live_sessions": return Response.json(sessions);
      case "kaitlyn_zoom_posts": return Response.json([]);
      case "registrants": return page(people);
      case "claim_live_send": {
        const { p_action, p_ids, p_count, p_retry } = JSON.parse(String(init?.body));
        const post_chat = p_action === "booking" && !history.some(p => p.action === "booking");
        history.push({ action: p_action, confirmed: p_count, retry: p_retry, chat: null,
          results: p_ids.map((registrant_id: string) => ({ registrant_id, result: null })) });
        return Response.json({ id: String(history.length), ids: p_ids, post_chat });
      }
      case "live_send_allowed": return Response.json(true);
      case "live_control_results": {
        const p = history[Number(q.get("press_id")!.slice(3)) - 1];
        const filter = q.get("registrant_id")!;
        const ids = filter.startsWith("in.") ? filter.slice(4, -1).split(",") : [filter.slice(3)];
        for (const row of p.results) if (ids.includes(row.registrant_id)) row.result = JSON.parse(String(init?.body)).result;
        return new Response(null, { status: 204 });
      }
      case "live_control_presses":
        if (init?.method !== "PATCH") return page([...history].reverse());
        Object.assign(history[Number(q.get("id")!.slice(3)) - 1], JSON.parse(String(init.body)));
        return new Response(null, { status: 204 });
      case "link_clicks": return page(["a", "a", "b", "unknown", "blocked", "stopped", "invalid", "no-consent"]
        .map(registrant_id => ({ registrant_id })));
      case "live_attendance_events":
        if (!events) return Response.json({ message: "feed offline" }, { status: 400 });
        return page([...events].sort((a, b) => a.occurred_at - b.occurred_at || a.event_ts - b.event_ts || a.kind.localeCompare(b.kind)));
      default: return Response.json({}, { status: 400 });
    }
  } } });
  const stopped = async () => new Set(["+14035550123"]);
  const read = (seconds = 300, flags = env) => loadControl(db, date, stopped, at(seconds), flags).then(c => c?.view ?? null);
  const provider = {
    sender: async () => async (seat: { id: string }, allowed: () => Promise<boolean>): Promise<Result> => {
      if (!await allowed()) return "skipped";
      sent.push(seat.id);
      return "tagged";
    },
    bot: async (_id: string | null, remove: boolean) => { bot.push(remove); return remove ? "removed" as const : "posted" as const; },
  };
  const press = (action: Operation | "remove", key: Confirmation | null, seconds = 300, flags = {}, role = "admin") =>
    runPress(db, { id: "desk", role }, "ailg-l", date, action, key, stopped, work => jobs.push(work),
      { ...configured, ...flags }, provider, () => at(seconds + clock.elapsed));
  return { read, db, requests, clock, history, jobs, sent, bot, provider, press };
}

test("room preview requires a trusted admin, live event and one valid date", () => {
  for (const role of [undefined, "moderator"]) assert.equal(canPreview(role, "ailg-l", date), false);
  for (const day of [null, "", [date], "2027-02-30", "not a date"]) assert.equal(canPreview("admin", "ailg-l", day), false);
  assert.equal(canPreview("admin", "ailg-r", date), false);
  assert.equal(canPreview("admin", "ailg-l", date), true);
  assert.equal(canPreview("admin", "ailg-l", undefined), true);
});

test("060 works with the directory writer off, 067 skips Vacation and uses Zoom times with a scheduled fallback", async () => {
  const seed = fixture([]);
  assert.equal((await seed.read())?.start, start);
  assert.match(seed.requests[0].q.get("select")!, /status|zoom_starts_at|zoom_ends_at/);
  const flags = { ...env, live_directory_enabled: "1" };
  const vacation = { ...session, status: "Vacation" };
  assert.equal(await fixture([], [vacation]).read(), null);
  const moved = { ...session, session_date: "2027-01-06", status: "Moved",
    starts_at: at(86400), ends_at: at(93600), zoom_starts_at: at(30), zoom_ends_at: at(7230) };
  const on = { ...session, status: "On", zoom_starts_at: null, zoom_ends_at: null };
  const { db, requests } = fixture([], [vacation, moved]);
  const read = (day?: string) => loadControl(db, day, async () => new Set(), at(7300), flags).then(c => c?.view ?? null);
  assert.equal(await read(date), null);
  assert.match(requests[0].q.get("select")!, /status,zoom_starts_at,zoom_ends_at/);
  const current = await read();
  assert.equal(current?.date, moved.session_date);
  assert.equal(current?.start, +at(30));
  assert.equal(current?.end, +at(7230));
  assert.equal((await fixture([], [on]).read(10, flags))?.start, start);
});

test("two read-only polls use Zoom order across pages, distinct seats, and only the selected occurrence", async () => {
  const { read, requests } = fixture([
    visit("phone", "a", "join", 50), visit("phone", "a", "leave", 30), visit("phone", "a", "join", 10),
    visit("laptop", "a", "join", 5), visit("browser", "b", "leave", 10), visit("browser", "b", "join", 10),
    visit("guest", null, "join", 120), visit("tablet", "stopped", "join", 5),
  ]);
  for (let i = 0; i < 2; i++) {
    const result = await read();
    assert.ok(result?.keys?.booking);
    assert.doesNotMatch(JSON.stringify(result), /@example|403555|abcdefgh/);
    assert.deepEqual(result, {
      sends: false, bot: false, disabled: result.disabled, keys: result.keys, history: [],
      date, start, end: +at(7200), checked: +at(300), feed: "zoom", lastDelivery: +at(121),
      room: 2, booking: 1, noShows: 1,
    });
  }
  for (const { table, method, q } of requests) {
    assert.equal(method, "GET");
    assert.equal(q.get("session_date"), "eq." + date);
    if (table === "live_sessions") assert.equal(q.get("event.slug"), "eq.ailg-l");
    else assert.equal(q.get("event_id"), "eq.live");
    if (table === "live_attendance_events") assert.equal(q.get("order"), "occurred_at.asc,event_ts.asc,kind.asc,id.asc");
    if (table === "registrants") assert.equal(q.get("source"), "neq.test");
    assert.notEqual(table, "link_clicks");
  }
});

test("later event_ts wins, and leaving one device keeps another connection present", async () => {
  const { read } = fixture([
    visit("p", "a", "join", 20, 2), visit("p", "a", "leave", 20, 1),
    visit("q", "a", "join", 10), visit("q", null, "leave", 30),
  ]);
  assert.equal((await read())?.room, 1);
});

test("no deliveries is unconfirmed, observed empty is zero, neither uses clicks", async () => {
  const waiting = fixture([]);
  const blank = await waiting.read();
  assert.equal(blank?.feed, "waiting");
  assert.equal(blank?.room, null);
  assert.equal(blank?.noShows, null);
  const empty = fixture([visit("p", "a", "join", 10), visit("p", "a", "leave", 20)]);
  const result = await empty.read();
  assert.equal(result?.room, 0);
  assert.equal(result?.booking, 0);
  assert.equal(result?.noShows, 2);
  assert.ok([...waiting.requests, ...empty.requests].every(r => r.table !== "link_clicks"));
});

test("feed failure with either legacy value uses unique human Zoom clicks for booking only, respecting STOP, consent and blocks", async () => {
  for (const flag of ["0", "1"]) {
    const { read, requests } = fixture(null);
    const view = await read(300, { ...env, zoom_attendance_enabled: flag });
    assert.equal(view?.feed, "clicks");
    assert.equal(view?.booking, 2);
    assert.equal(view?.room, null);
    assert.equal(view?.noShows, null);
    assert.equal(requests.some(r => r.table === "live_attendance_events"), true);
    const q = requests.find(r => r.table === "link_clicks")!.q;
    assert.deepEqual(["event_id", "session_date", "path", "outcome", "bot"].map(k => q.get(k)),
      ["eq.live", "eq." + date, "eq.zoom", "eq.live", "eq.false"]);
    assert.deepEqual(q.getAll("at"), ["gte." + at(-1800).toISOString(), "lte." + at(300).toISOString()]);
  }
});

test("outside the session only the schedule and history are read, no-show preview closes at minute 15", async () => {
  const { read, requests } = fixture([visit("p", "a", "join", -100)]);
  for (const second of [-1801, 10801]) assert.equal((await read(second))?.feed, "outside");
  assert.ok(requests.every(r => r.table === "live_sessions" || r.table === "live_control_presses"));
  for (const second of [-1800, -1, 900, 10800]) {
    const view = await read(second);
    assert.equal(view?.room, 1);
    assert.equal(view?.noShows, null);
  }
  for (const second of [0, 899]) assert.equal((await read(second))?.noShows, 2);
});

test("STOP read failure keeps the room count but hides both previews", async () => {
  const { db } = fixture([visit("p", "a", "join", 5)]);
  const view = (await loadControl(db, date, async () => { throw Error("offline"); }, at(300), env))?.view;
  assert.equal(view?.room, 1);
  assert.equal(view?.booking, null);
  assert.equal(view?.noShows, null);
});

test("a confirmed 214 reserves before dispatch, then only 9 newcomers and one chat for the session", async () => {
  const people = Array.from({ length: 223 }, (_, i) => ({
    ...seats[0], id: String(i), email: i + "@example.invalid", phone: String(4035551000 + i),
  }));
  const visits = people.map(p => visit(p.id, p.id, "join", 10));
  const room = visits.slice(0, 214);
  const f = fixture(room, [session], people);
  const key = (await f.read())!.keys!.booking;
  assert.match(await f.press("booking", key), /Sending to 214/);
  assert.equal(f.sent.length, 0);
  assert.equal((await f.read())!.booking, 0);
  await f.jobs.shift()!();
  room.push(...visits.slice(214));
  const next = await f.read();
  assert.equal(next?.booking, 9);
  assert.equal(next?.history[0].accepted, 214);
  assert.ok(!("recipients" in next!.history[0]));
  assert.match(await f.press("booking", next!.keys!.booking), /Sending to 9/);
  await f.jobs.shift()!();
  assert.equal((await f.read())!.booking, 0);
  assert.equal(new Set(f.sent).size, 223);
  assert.equal(f.sent.length, 223);
  assert.deepEqual(f.bot, [false]);
});

test("cancel, OFF, moderator and wrong window never reserve", async () => {
  const room = [visit("phone", "a", "join", 1)];
  const f = fixture(room);
  const key = (await f.read())!.keys!.booking;
  await f.press("booking", null);
  await f.press("booking", key, 300, { live_sends_enabled: "0" });
  await f.press("booking", key, 300, {}, "moderator");
  for (const time of [-1801, 10801]) await f.press("booking", key, time);
  assert.equal(f.history.length, 0);
  assert.equal(f.jobs.length, 0);
});

test("a no-show must never have joined, even on another seat with the same phone", async () => {
  const people = [...seats, { ...seats[0], id: "again" }];
  for (const time of [0, 899]) {
    const f = fixture([visit("a", "a", "leave", -1), visit("c", "c", "join", -1)], [session], people);
    const key = (await f.read())!.keys!.rejoin;
    await f.press("rejoin", key, time, { live_rejoin_enabled: "0" });
    for (const t of [-1, 900]) await f.press("rejoin", key, t);
    assert.equal(f.jobs.length, 0);
    await f.press("rejoin", key, time);
    await f.jobs.shift()!();
    assert.deepEqual(f.sent, ["b"]);
    assert.deepEqual(f.bot, []);
  }
});

test("click fallback requires its own confirmation, no reminders, provider errors stay reserved", async t => {
  const error = t.mock.method(console, "error", () => {});
  const f = fixture(null);
  const keys = (await f.read())!.keys!;
  assert.match(error.mock.calls[0].arguments[0], /068/);
  const zoom = fixture([visit("a", "a", "join", 1), visit("b", "b", "join", 1)]);
  await f.press("booking", (await zoom.read())!.keys!.booking);
  await f.press("rejoin", keys.rejoin);
  assert.equal(f.jobs.length, 0);
  f.provider.sender = async () => { throw Error("AC down"); };
  f.provider.bot = async () => { throw Error("bot down"); };
  await f.press("booking", keys.booking);
  await f.jobs.shift()!();
  assert.equal(f.history[0].chat, "failed");
  assert.deepEqual(f.history[0].results.map(row => row.result), ["error", "error"]);
  assert.equal((await f.read())!.keys!.retryBooking.count, 2);
  assert.equal((await f.read())!.booking, 0);
});

test("Remove Kaitlyn runs immediately and independently of attendance, STOP and AC", async () => {
  const f = fixture(null);
  await f.press("remove", null, 300, { RECALL_API_KEY: "" });
  assert.deepEqual(f.bot, []);
  await f.press("remove", null, 300, { live_sends_enabled: "0", ACTIVECAMPAIGN_API_KEY: "" });
  assert.deepEqual(f.bot, [true]);
  assert.equal(f.history[0].chat, "removed");
  assert.equal(f.jobs.length, 0);
  assert.ok(!f.requests.some(r => r.table === "live_attendance_events"));
});

test("only the assigned bot gets the chat link or leave request", async () => {
  const id = "11111111-2222-3333-4444-555555555555";
  const { db } = fixture(null);
  const fake = { RECALL_API_KEY: "fixture", RECALL_REGION: "us-east-1" };
  const calls: string[] = [];
  const send: typeof fetch = async (input, init) => {
    calls.push(String(input));
    assert.equal(init?.method, "POST");
    if (init?.body) assert.match(JSON.parse(String(init.body)).message, /book\/ailg-live\?utm_content=chat/);
    return new Response(null);
  };
  assert.equal(await kaitlyn(id, false, {}, db, "ailg-l", send), "failed");
  assert.equal(await kaitlyn(null, false, fake, db, "ailg-l", send), "failed");
  assert.equal(await kaitlyn(id, false, fake, db, "ailg-l", send), "posted");
  assert.equal(await kaitlyn(id, true, fake, db, "ailg-l", send), "removed");
  assert.deepEqual(calls, ["send_chat_message", "leave_call"].map(path => "https://us-east-1.recall.ai/api/v1/bot/" + id + "/" + path + "/"));
});

test("AC requires an existing exact trigger, contact, verified personal URL and final consent", async () => {
  const seat = { id: "a", email: "a@example.invalid", phone: "+14035550101", token: "abcdefghjkmn" };
  const writes: unknown[] = [];
  let link = "other", tag = "other";
  const body = <T>(path: string, init?: RequestInit) => {
    if (path.startsWith("/tags?")) return { tags: [{ id: "8", tag }] } as T;
    if (path.startsWith("/contacts?")) return { contacts: [{ ...seat, id: "1" }] } as T;
    if (path === "/contacts/1/fieldValues?limit=100") return { fieldValues: [{ field: "89", value: link }] } as T;
    assert.equal(path, "/contactTags");
    writes.push(JSON.parse(String(init?.body)));
    return (writes.length === 1 ? { contactTag: { id: "17" } } : null) as T;
  };
  const api = async <T>(path: string, init?: RequestInit) => {
    const data = body<T>(path, init);
    return { body: data, status: data ? 200 : writes.length === 2 ? 422 : 429 };
  };
  const yes = async () => true;
  await assert.rejects(tagSender("booking", configured, api), /Missing/);
  tag = "ailg-l_resend_join";
  const send = await tagSender("rejoin", configured, api);
  assert.equal(await send(seat, yes), "skipped");
  link = "https://join.bookmoreshowings.com/" + seat.token;
  assert.equal(await send({ ...seat, phone: "+14035550102" }, yes), "skipped");
  assert.equal(await send(seat, async () => false), "skipped");
  assert.equal(await send(seat, yes), "tagged");
  assert.deepEqual(writes, [{ contactTag: { contact: "1", tag: "8" } }]);
  assert.equal(await send(seat, yes), "skipped");
  assert.equal(await send(seat, yes), "error"); // second 429 after the AC client retry
});

test("polling pauses when hidden, resets after success, stops after five failures or lost access", async t => {
  assert.deepEqual([0,1,2,3,4,5].map(pollDelay), [5000,10000,20000,40000,60000,null]);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = Object.assign(new EventTarget(), { hidden: true });
  let reads = 0, stops = 0;
  const startPolling = () => pollRoom(page, async () => {
    reads++;
    return reads === 2 ? "success" : reads === 8 ? "stop" : "failed";
  }, () => stops++, 0);
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await Promise.resolve(); };
  startPolling();
  await tick(60000);
  assert.equal(reads, 0);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  await tick(0);
  await tick(9999);
  assert.equal(reads, 1);
  for (const ms of [1,5000,10000,20000,40000,60000,60000]) await tick(ms);
  assert.equal(reads, 7);
  assert.equal(stops, 1);
  startPolling();
  await tick(0);
  await tick(60000);
  assert.equal(reads, 8);
  assert.equal(stops, 1);
});

test("unset tag, missing AC credentials or session bot disable the corresponding controls and direct actions", async () => {
  for (const flag of ["AILG_L_PITCH_TAG", "AILG_L_REJOIN_TAG", "ACTIVECAMPAIGN_API_KEY", "RECALL_API_KEY", "kaitlyn_bot_id"]) {
    const f = fixture([visit("p", "a", "join", 1)], [{ ...session, [flag]: null }]);
    const flags = { ...configured, [flag]: "" };
    const view = (await f.read(300, flags))!;
    const action = flag === "AILG_L_REJOIN_TAG" ? "rejoin" : "booking";
    assert.match(view.disabled[action]!, /trigger|Kaitlyn/);
    if (flag === "kaitlyn_bot_id") assert.equal(view.bot, false);
    await f.press(action, view.keys![action], 300, flags);
    assert.equal(f.history.length, 0);
  }
});

test("200 confirmed, two leave, only errors including the timed-out tail are retried", async () => {
  const people = Array.from({ length: 200 }, (_, i) => ({
    ...seats[0], id: String(i), email: i + "@example.invalid", phone: String(4035551000 + i),
  }));
  const visits = people.map(p => visit(p.id, p.id, "join", 10));
  const f = fixture(visits, [session], people);
  const key = (await f.read())!.keys!.booking;
  visits.push(visit("198", "198", "leave", 20), visit("199", "199", "leave", 20));
  const success = f.provider.sender;
  f.provider.sender = async () => async seat => {
    if (seat.id === "0") return "skipped";
    if (seat.id === "1") return "error";
    if (seat.id === "5") f.clock.elapsed = 270;
    f.sent.push(seat.id);
    return "tagged";
  };
  assert.match(await f.press("booking", key), /Sending to 198 of 200/);
  await f.jobs.shift()!();
  const first = (await f.read())!;
  assert.equal(first.history[0].confirmed, 200);
  assert.equal(first.history[0].accepted, 4);
  assert.equal(first.history[0].errors, 193);
  assert.equal(first.history[0].pending, 0);
  assert.equal(first.booking, 0);
  assert.equal(first.keys!.retryBooking.count, 193);
  assert.doesNotMatch(JSON.stringify(first.history), /registrant_id|results/);
  visits.push(visit("198", "198", "join", 50));
  const retry = first.keys!.retryBooking;
  await f.press("retryBooking", retry, 300, {}, "moderator");
  await f.press("retryBooking", retry, 300, { live_sends_enabled: "0" });
  await f.press("retryBooking", key);
  assert.equal(f.jobs.length, 0);
  f.provider.sender = success;
  await f.press("retryBooking", retry);
  assert.equal(f.history[1].retry, true);
  assert.equal((await f.read())!.keys!.retryBooking.count, 0);
  await f.jobs.shift()!();
  assert.equal(new Set(f.sent).size, 197);
  assert.equal(f.sent.length, 197);
  assert.ok(f.sent.includes("1") && !f.sent.includes("0") && !f.sent.includes("198"));
  assert.equal((await f.read())!.booking, 1);
  assert.deepEqual(f.bot, [false]);
  assert.match(await f.press("retryBooking", retry), /Sent to 0/);
});

test("fresh eligibility replaces a changed list and stays within the approved count", async () => {
  const visits = [visit("a", "a", "join", 1)];
  const f = fixture(visits);
  const key = (await f.read())!.keys!.booking;
  visits.push(visit("a", "a", "leave", 2), visit("b", "b", "join", 3), visit("c", "c", "join", 4));
  await f.press("booking", key);
  await f.jobs.shift()!();
  assert.deepEqual(f.sent, ["b"]);
  assert.equal((await f.read())!.booking, 1);
});

test("no-show retries exclude new joins, never use booking failures or escape the first 15 minutes", async () => {
  const visits = [visit("a", "a", "join", 5)];
  const f = fixture(visits);
  const success = f.provider.sender;
  f.provider.sender = async () => async () => "error";
  await f.press("rejoin", (await f.read())!.keys!.rejoin);
  await f.jobs.shift()!();
  const keys = (await f.read())!.keys!;
  assert.equal(keys.retryBooking.count, 0);
  assert.equal(keys.retryRejoin.count, 2);
  await f.press("retryRejoin", keys.retryRejoin, 900);
  await f.press("retryRejoin", keys.retryRejoin, 300, { live_rejoin_enabled: "0" });
  assert.equal(f.jobs.length, 0);
  visits.push(visit("b", "b", "join", 20));
  f.provider.sender = success;
  await f.press("retryRejoin", keys.retryRejoin);
  await f.jobs.shift()!();
  assert.deepEqual(f.sent, ["c"]);
  assert.deepEqual(f.bot, []);
});

test("the SMS sender never receives a one-tap seat without SMS consent, even with a phone on file", async () => {
  const people = [seats[0], { ...seats[1], sms_consent: false }];
  for (const action of ["booking", "rejoin"] as const) {
    const visits = action === "booking" ? people.map(p => visit(p.id, p.id, "join", 1)) : [visit("c", "c", "join", 1)];
    const f = fixture(visits, [session], people);
    await f.press(action, (await f.read())!.keys![action]);
    await f.jobs.shift()!();
    assert.deepEqual(f.sent, ["a"]);
    assert.deepEqual(f.history[0].results.map(r => r.registrant_id), ["a"]);
  }
});
