import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { audience, canPreview } from "./live-control.ts";

const env = { live_events_enabled: "1", live_control_enabled: "1", zoom_attendance_enabled: "1" };
const date = "2027-01-05";
const start = Date.parse("2027-01-06T00:00:00Z");
const at = (seconds: number) => new Date(start + seconds * 1000);
const session = {
  event_id: "live", session_date: date, starts_at: at(0), ends_at: at(7200),
  event: { slug: "ailg-l", full_title: "AILG Live", short_name: "Live" },
};
const visit = (participant_key: string, registrant_id: string | null, kind: string, second: number, event_ts = second) =>
  ({ participant_key, registrant_id, kind, occurred_at: second, event_ts, received_at: at(second + 1) });
const seats = ["a", "b", "c", "blocked", "stopped", "no-consent", "invalid"].map(id => ({
  id, phone: id === "invalid" ? null : id === "stopped" ? "(403) 555-0123" : "4035550199",
  sms_consent: id !== "no-consent", blocked_at: id === "blocked" ? at(0) : null,
}));

function fixture(events: ReturnType<typeof visit>[] | null, sessions: unknown[] = [session]) {
  const requests: { method: string; table: string; q: URLSearchParams }[] = [];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    const table = pathname.split("/").at(-1)!;
    requests.push({ method: init?.method ?? "GET", table, q });
    const from = Number(q.get("offset"));
    const page = (rows: unknown[]) => Response.json(rows.slice(from, from + 2));
    switch (table) {
      case "live_sessions": return Response.json(sessions);
      case "registrants": return page(seats);
      case "link_clicks": return page(["a", "a", "b", "unknown", "blocked", "stopped", "invalid", "no-consent"]
        .map(registrant_id => ({ registrant_id })));
      case "live_attendance_events":
        if (!events) return Response.json({ message: "feed offline" }, { status: 400 });
        return page([...events].sort((a, b) => a.occurred_at - b.occurred_at || a.event_ts - b.event_ts || a.kind.localeCompare(b.kind)));
      default: return Response.json({}, { status: 400 });
    }
  } } });
  const stopped = async () => new Set(["+14035550123"]);
  const read = (seconds = 300, flags = env) => audience(db, date, stopped, at(seconds), flags);
  return { read, db, requests };
}

test("room preview requires both switches, trusted admin, AILG Live and one valid date", () => {
  for (const role of [undefined, "moderator"]) assert.equal(canPreview(role, "ailg-l", date, env), false);
  for (const flags of [{}, { ...env, live_control_enabled: "0" }, { ...env, live_events_enabled: "0" }]) {
    assert.equal(canPreview("admin", "ailg-l", date, flags), false);
  }
  for (const day of [null, "", [date], "2027-02-30", "not a date"]) assert.equal(canPreview("admin", "ailg-l", day, env), false);
  assert.equal(canPreview("admin", "ailg-r", date, env), false);
  assert.equal(canPreview("admin", "ailg-l", date, env), true);
  assert.equal(canPreview("admin", "ailg-l", undefined, env), true);
});

test("060 works without directory columns, 067 skips Vacation and uses Zoom times with a scheduled fallback", async () => {
  const seed = fixture([]);
  assert.equal((await seed.read())?.start, start);
  assert.doesNotMatch(seed.requests[0].q.get("select")!, /status|zoom_starts_at|zoom_ends_at/);
  const flags = { ...env, live_directory_enabled: "1" };
  const vacation = { ...session, status: "Vacation" };
  const moved = { ...session, session_date: "2027-01-06", status: "Moved",
    starts_at: at(86400), ends_at: at(93600), zoom_starts_at: at(30), zoom_ends_at: at(7230) };
  const on = { ...session, status: "On", zoom_starts_at: null, zoom_ends_at: null };
  const { db, requests } = fixture([], [vacation, moved]);
  const read = (day?: string) => audience(db, day, async () => new Set(), at(7300), flags);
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
    assert.deepEqual(result, {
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

test("feed failure or OFF uses unique human Zoom clicks for booking only, respecting STOP, consent and blocks", async () => {
  for (const flag of ["0", "1"]) {
    const { read, requests } = fixture(null);
    const view = await read(300, { ...env, zoom_attendance_enabled: flag });
    assert.equal(view?.feed, "clicks");
    assert.equal(view?.booking, 2);
    assert.equal(view?.room, null);
    assert.equal(view?.noShows, null);
    assert.equal(requests.some(r => r.table === "live_attendance_events"), flag === "1");
    const q = requests.find(r => r.table === "link_clicks")!.q;
    assert.deepEqual(["event_id", "session_date", "path", "outcome", "bot"].map(k => q.get(k)),
      ["eq.live", "eq." + date, "eq.zoom", "eq.live", "eq.false"]);
    assert.deepEqual(q.getAll("at"), ["gte." + at(-1800).toISOString(), "lte." + at(300).toISOString()]);
  }
});

test("outside the session only the schedule is read, no-show preview closes at minute 15", async () => {
  const { read, requests } = fixture([visit("p", "a", "join", -100)]);
  for (const second of [-1801, 10801]) assert.equal((await read(second))?.feed, "outside");
  assert.ok(requests.every(r => r.table === "live_sessions"));
  for (const second of [-1800, -1, 900, 10800]) {
    const view = await read(second);
    assert.equal(view?.room, 1);
    assert.equal(view?.noShows, null);
  }
  for (const second of [0, 899]) assert.equal((await read(second))?.noShows, 2);
});

test("STOP read failure keeps the room count but hides both previews", async () => {
  const { db } = fixture([visit("p", "a", "join", 5)]);
  const view = await audience(db, date, async () => { throw Error("offline"); }, at(300), env);
  assert.equal(view?.room, 1);
  assert.equal(view?.booking, null);
  assert.equal(view?.noShows, null);
});
