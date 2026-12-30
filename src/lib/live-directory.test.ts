import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { syncDirectory } from "./live-directory.ts";
import { names, type Title, zone } from "./funnel-sheet.ts";
import { liveSession } from "./live-events.ts";
import { nextCalendarSession } from "./live-calendar.ts";
import { zoned } from "./tz.ts";

const env = {
  DIRECTORY_SHEET_ID: "fixture", DIRECTORY_CLIENT_ID: "fixture", LIVE_CALENDAR_ID: "fixture@group.calendar.google.com",
  DIRECTORY_REFRESH_TOKEN: "fixture", DIRECTORY_CLIENT_SECRET: "fixture",
  ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture",
};
process.env.BMS_OPS_URL = "https://bridge.invalid";
process.env.LARRY_BRIDGE_SECRET = "fixture";
const snapshot: Record<string, { id: number; occurrences: Record<string,string> }> =
  JSON.parse(readFileSync(new URL("./fixtures/zoom-2027.json", import.meta.url), "utf8"));

function fixture(t: TestContext) {
  const webinars: Record<string, string> = {};
  const live = [["Date", "", "Event", "", "", "Status"]];
  const daily = [["Date", "AILG-R ad mode", ...Array(14).fill(""), "AILG-R webinar"],
    ...["2027-12-24","2027-12-25","2027-12-31"].map((date,i) => [date,"Off",...Array(14).fill(""),i === 2 ? "On" : "Off"])];
  const sessions = Object.entries(snapshot).flatMap(([name, data]) =>
    Object.entries(data.occurrences).map(([date, occurrence], i) => {
      const title = (name === "2-Day Challenge" ? "AI Realtor Challenge, Day " + (i % 2 + 1) : name) as Title;
      const { slug, session } = names[title];
      webinars[slug] = String(data.id);
      const [, m, d] = date.split("-").map(Number);
      const start = zoned(2027,m,d,19,0,zone).toISOString();
      live.push([date,"",title,"","", "On"]);
      return { slug, session, date, start, occurrence, occupied: false, status: "On", calendar_id: null as string | null };
    }));
  const zoom = sessions.map(s => ({ slug: s.slug, occurrence_id: s.occurrence, start_time: s.start, duration: s.session === "d2" ? 90 : 120 }));
  const entries = new Map<string, { id: string; etag: string; summary: string; start: {dateTime:string}; end: {dateTime:string} }>();
  const state = { webinars, sessions, days: [] as string[], recorded_seats: [] as string[] };
  const f = { live, daily, state, zoom, entries, alerts: 0, writes: 0, failure: "", zoomMethods: [] as string[], calendarCalls: [] as string[] };
  const claims = new Set<string>();
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), path = url.pathname, method = init?.method ?? "GET";
    const body = () => JSON.parse(String(init?.body));
    const fail = () => new Response(null,{status:503});
    if (url.host === "db.invalid") {
      if (method !== "GET") f.writes++;
      if (path.endsWith("/funnel_snapshot")) return Response.json(state);
      if (path.endsWith("/claim_funnel_sync") || path.endsWith("/funnel_sync_lock")) return Response.json(f.failure !== "busy");
      if (path.endsWith("/sync_live_directory")) {
        if (f.failure === "occupied") return fail();
        for (const update of body().p_changes) {
          const s = sessions.find(s => s.slug === update.slug && s.date === update.date)!;
          s.status = update.status;
          s.calendar_id = update.calendar_id;
        }
        for (const day of body().p_days) {
          if (day.closed) state.days.push(day.date);
          else state.days = state.days.filter(d => d !== day.date);
        }
        return Response.json(null);
      }
      if (path.endsWith("/live_sessions")) {
        assert.equal(url.searchParams.get("status"), "neq.Vacation");
        const rows = sessions.filter(s => s.slug === "kai-live" && s.date >= "2027-03-10" && s.status !== "Vacation");
        return Response.json(rows.slice(0,1).map(s => ({ event_id: "kai", session_date: s.date, starts_at: s.start,
          ends_at: new Date(Date.parse(s.start)+7200000).toISOString(), event: { slug: s.slug } })));
      }
      assert.ok(path.endsWith("/live_directory_alerts"));
      if (method === "DELETE") { claims.clear(); return Response.json([]); }
      const { issue } = body();
      if (claims.has(issue)) return Response.json([]);
      claims.add(issue);
      return Response.json([{ issue }]);
    }
    if (url.host === "bridge.invalid") { f.alerts++; return Response.json({ ok: true }); }
    if (path.endsWith("/token")) return Response.json({ access_token: "fake" });
    if (url.host === "sheets.googleapis.com") {
      assert.equal(method,"GET");
      assert.deepEqual(url.searchParams.getAll("ranges"),["'Live Events 2027'!A:F","'Daily Plan'!A3:ZZ373"]);
      return f.failure === "Sheets" ? fail() : Response.json({ valueRanges: [{ values: live },{ values: daily }] });
    }
    if (url.host === "api.zoom.us") {
      f.zoomMethods.push(method);
      const id = path.split("/").at(-1);
      return Response.json({ id, occurrences: zoom.filter(z => webinars[z.slug] === id) });
    }
    assert.equal(url.host,"www.googleapis.com");
    assert.ok(path.startsWith("/calendar/v3/calendars/fixture%40group.calendar.google.com/events"));
    if (method === "GET") {
      assert.equal(url.searchParams.get("privateExtendedProperty"), "owner=classroom-live-2027");
      return Response.json({ summary: f.failure === "wrong calendar" ? "Personal" : "Live Events", items: [...entries.values()] });
    }
    f.calendarCalls.push(method);
    assert.equal(url.searchParams.get("sendUpdates"), "none");
    if (f.failure === "Calendar" && f.calendarCalls.length === 2) return fail();
    const id = method === "POST" ? body().id : path.split("/").at(-1)!;
    if (method !== "POST") assert.equal(new Headers(init?.headers).get("if-match"), entries.get(id)?.etag);
    if (method === "DELETE") { entries.delete(id); return new Response(null,{status:204}); }
    const entry = { ...body(), id, etag: "test" };
    entries.set(id, entry);
    return Response.json(entry);
  };
  t.mock.method(globalThis,"fetch",send);
  const db = createClient("https://db.invalid","fixture",{ global: { fetch: send } });
  return { f, db, run: (dry = false, config = env) => syncDirectory(db,config,send,Date.parse("2026-12-29"),dry) };
}

test("114 seeded nights including opaque moved IDs, GET-only Zoom API, Q off days, private calendar and repeat", async t => {
  const { f, run } = fixture(t);
  f.live.find(row => row[0] === "2027-07-08")![5] = "Moved";
  f.daily[1][0] = Date.parse("2027-12-24") / 86400000 + 25569;
  const result = await run();
  assert.equal(result.ok,true);
  assert.deepEqual(f.zoomMethods,["GET","GET","GET"]);
  assert.equal(f.entries.size,114);
  assert.deepEqual(f.state.days,["2027-12-24","2027-12-25"]);
  assert.equal(f.state.sessions.find(s => s.date === "2027-07-08")?.status,"Moved");
  assert.ok(f.state.sessions.every(s => s.calendar_id && f.entries.has(s.calendar_id)));
  const starts = [...f.entries.values()].map(e => e.start.dateTime);
  assert.ok(starts.includes("2027-01-06T00:00:00.000Z") && starts.includes("2027-07-08T23:00:00.000Z"));
  assert.ok([...f.entries.values()].every(e => Date.parse(e.end.dateTime)-Date.parse(e.start.dateTime) === 7200000));
  assert.deepEqual((await run()).calendar,[]);
  f.entries.values().next().value!.summary = "drift";
  assert.equal((await run()).calendar.length,1);
  assert.equal(f.calendarCalls.at(-1),"PATCH");
  f.daily[1][16] = "On";
  f.daily.forEach(row => row.splice(2,0,""));
  await run();
  assert.deepEqual(f.state.days,["2027-12-25"]);
});

test("Vacation, Skipped and removal close dates and remove only those events, Katherine rolls to Mar 17", async t => {
  const { f, db, run } = fixture(t);
  const mar10 = f.live.find(row => row[0] === "2027-03-10")!;
  // Use the example's Mar 17 in place of the production snapshot's moved Mar 18.
  const s = f.state.sessions.find(s => s.date === "2027-03-18")!;
  f.live.find(row => row[0] === s.date)![0] = s.date = "2027-03-17";
  f.zoom.find(z => z.occurrence_id === s.occurrence)!.start_time = s.start = "2027-03-17T23:00:00.000Z";
  await run();
  mar10[5] = "Vacation";
  f.live[1][5] = "Skipped";
  f.live.splice(2,1);
  assert.equal((await run()).changed,3);
  assert.equal(f.entries.size,111);
  const now = new Date("2027-03-09");
  assert.equal((await liveSession(db,{event:"kai-live",now,by:"start"}))?.details.session_date,"2027-03-17");
  assert.equal((await nextCalendarSession(db,{event_id:"kai",session_date:"2027-03-10"},now))?.session_date,"2027-03-17");
  mar10[5] = "On";
  assert.equal((await run()).calendar.length,1);
  assert.equal(f.entries.size,112);
});

test("unmatched replacement holds the original, duration drift holds Day 2, one alert", async t => {
  const { f, run } = fixture(t);
  await run();
  f.live.find(r => r[0] === "2027-04-13" && r[2] === "AILG Live")![0] = "2027-04-14";
  f.zoom.find(z => z.duration === 90)!.duration = 120;
  const result = await run();
  assert.ok(result.held.includes("no Zoom occurrence for AILG Live 2027-04-14"));
  assert.equal(result.held.length,2);
  assert.deepEqual(result.calendar,[]);
  await run();
  assert.equal(f.alerts,1);
  assert.ok(f.zoomMethods.every(method => method === "GET"));
});

test("occupied dates or six changes hold the entire plan, five pass", async t => {
  const { f, run } = fixture(t);
  f.live[1][5] = "Vacation";
  f.state.sessions[0].occupied = true;
  assert.equal((await run()).stage,"blocked");
  f.state.sessions[0].occupied = false;
  f.state.recorded_seats.push("2027-12-25");
  assert.equal((await run()).stage,"blocked");
  f.state.recorded_seats.pop();
  for (const row of f.live.slice(1,5)) row[5] = "Vacation";
  assert.equal((await run()).stage,"blocked");
  assert.equal(f.entries.size,0);
  assert.deepEqual(f.state.days,[]);
  f.live[4][5] = "On";
  assert.equal((await run()).changed,5);
});

test("inert without credentials, dry-run returns diff without DB, calendar or alert writes", async t => {
  const { f, run } = fixture(t);
  assert.equal((await run(false,{...env,DIRECTORY_REFRESH_TOKEN:""})).ok,false);
  const result = await run(true);
  assert.equal(result.diff.length,2);
  assert.equal(result.calendar.length,114);
  assert.equal((await run(true,{...env,LIVE_CALENDAR_ID:"primary"})).ok,false);
  f.daily.splice(1);
  assert.equal((await run(true)).ok,false);
  assert.equal(f.writes+f.calendarCalls.length+f.alerts,0);
});

test("outage, empty and malformed tabs retain the previous dates and alert once", async t => {
  const { f, run } = fixture(t);
  await run();
  f.failure = "Sheets";
  assert.equal((await run()).ok,false);
  f.failure = "";
  f.daily[1][16] = "";
  assert.equal((await run()).ok,false);
  f.daily[1][16] = "On";
  f.live[1][0] = "2027-02-31";
  assert.equal((await run()).ok,false);
  f.live.splice(1);
  assert.equal((await run()).ok,false);
  assert.equal(f.alerts,1);
  assert.equal(f.entries.size,114);
  assert.equal(f.state.days.length,2);
});

test("mid-calendar failure or occupied RPC race compensates confirmed writes before retry", async t => {
  const { f, run } = fixture(t);
  f.failure = "Calendar";
  assert.equal((await run()).ok,false);
  assert.equal(f.entries.size,0);
  assert.deepEqual(f.state.days,[]);
  f.failure = "";
  await run();
  f.live[1][5] = "Vacation";
  f.failure = "occupied";
  assert.equal((await run()).ok,false);
  assert.equal(f.entries.size,114);
  assert.equal(f.state.sessions[0].status,"On");
  f.failure = "";
  assert.equal((await run()).ok,true);
  assert.equal(f.entries.size,113);
});

test("a wrong calendar, duplicate live date or missing webinar header cannot change the schedule", async t => {
  const { f, run } = fixture(t);
  f.failure = "wrong calendar";
  assert.equal((await run()).stage, "Calendar");
  f.failure = "";
  f.live.push(f.live[1]);
  assert.equal((await run()).stage, "Sheets");
  f.live.pop();
  f.daily[0][16] = "ad mode";
  assert.equal((await run()).stage, "Sheets");
  assert.equal(f.calendarCalls.length, 0);
  assert.deepEqual(f.state.days, []);
});

test("a manual event in Live Events stays untouched, a concurrent run cannot insert duplicates", async t => {
  const { f, run } = fixture(t);
  const manual = { id: "manual", etag: "manual", summary: "AILG Live", start: { dateTime: "2027-01-06T00:00:00Z" },
    end: { dateTime: "2027-01-06T02:00:00Z" } };
  f.entries.set(manual.id, manual);
  f.failure = "busy";
  assert.equal((await run()).ok, false);
  assert.equal(f.calendarCalls.length, 0);
  f.failure = "";
  assert.equal((await run()).ok, true);
  f.live[1][5] = "Skipped";
  assert.equal((await run()).ok, true);
  assert.equal(f.entries.get(manual.id), manual);
  assert.equal(f.entries.size, 114);
});

test("sheet text dates and annotated statuses normalize without relaxing date or status validation", async t => {
  const { f, run } = fixture(t);
  f.live[1][0] = "Tue, Jan 5, 2027";
  f.live[1][5] = "on (confirmed)";
  f.live[2][0] = "Jan 19, 2027";
  f.daily[1][0] = "Dec 24, 2027";
  const skipped = f.live.find(row => row[0] === "2027-03-03")!;
  skipped[5] = "Skipped (day after Hawaii; promo would run on vacation)";
  assert.equal((await run()).ok, true);
  assert.equal(f.state.sessions.find(s => s.date === "2027-03-03")?.status, "Vacation");
  assert.deepEqual(f.state.days, ["2027-12-24", "2027-12-25"]);
  skipped[5] = "Skippped";
  assert.equal((await run()).stage, "Sheets");
  skipped[5] = "Onward";
  assert.equal((await run()).stage, "Sheets");
  skipped[5] = "On";
  skipped[0] = "Feb 29, 2027";
  assert.equal((await run()).stage, "Sheets");
});

test("Vacation and Skipped close without a Zoom match, but an occupied closure still blocks everything", async t => {
  const { f, run } = fixture(t);
  await run();
  f.zoom.splice(0, 2);
  f.live[1][5] = "Vacation";
  f.live[2][5] = "SKIPPED (away)";
  f.state.sessions[0].occupied = true;
  assert.equal((await run()).stage, "blocked");
  assert.equal(f.entries.size, 114);
  f.state.sessions[0].occupied = false;
  const result = await run();
  assert.deepEqual(result.held, []);
  assert.equal(result.changed, 2);
  assert.equal(f.entries.size, 112);
  assert.ok(f.state.sessions.slice(0, 2).every(s => s.status === "Vacation"));
});

test("unmatched nights do not consume the five-change allowance", async t => {
  const { f, run } = fixture(t);
  for (const row of f.live.slice(1, 4)) row[5] = "Vacation";
  f.live.push(["2027-04-14", "", "AILG Live", "", "", "On"]);
  const result = await run();
  assert.deepEqual(result.held, ["no Zoom occurrence for AILG Live 2027-04-14"]);
  assert.equal(result.changed, 5);
  assert.deepEqual(f.state.days, ["2027-12-24", "2027-12-25"]);
});

test("cleared cells inside either tab abort before changes, trailing blank rows are harmless", async t => {
  const { f, run } = fixture(t);
  const original = f.live[2];
  f.live[2] = [];
  assert.equal((await run()).stage, "Sheets");
  f.live[2] = original;
  const daily = f.daily[2];
  f.daily[2] = [" ", ""];
  assert.equal((await run()).stage, "Sheets");
  assert.equal(f.entries.size, 0);
  assert.equal(f.state.sessions[1].status, "On");
  assert.deepEqual(f.state.days, []);
  f.daily[2] = daily;
  f.live.push([], [" "]);
  assert.equal((await run()).ok, true);
});
