import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { seedDirectory } from "../../scripts/seed-directory.mjs";
import { createClient } from "@supabase/supabase-js";
import { syncDirectory } from "./live-directory.ts";
import { zoned } from "./tz.ts";

const snapshot = JSON.parse(readFileSync(new URL("./fixtures/zoom-2027.json", import.meta.url), "utf8"));
const { requests } = seedDirectory(snapshot);
type Cell = { userEnteredValue: { stringValue?: string; formulaValue?: string } };
const [sessions, funnels]: string[][][] = requests.flatMap(r => "updateCells" in r && r.updateCells
  ? [r.updateCells.rows.map(row => row.values.map(({ userEnteredValue: v }: Cell) => String(v.stringValue ?? v.formulaValue)))] : []);

test("both tabs seed exactly the three live webinars and all 114 On nights from 060", () => {
  const sql = readFileSync(new URL("../../supabase/migrations/060_live_sessions.sql", import.meta.url), "utf8");
  const slugs = new Map([["ailg_live", "ailg-l"], ["kai_live", "kai-live"], ["challenge", "challenge"]]);
  assert.equal(sessions.length, 115);
  assert.equal(funnels.length, 4);
  assert.equal(funnels[0].at(-1), "pitch_offset_min");
  for (const [i, [key, slug]] of [...slugs].entries()) {
    assert.equal(funnels[i + 1][0], key);
    assert.equal(funnels[i + 1].at(-1), "65");
    const rows = sessions.slice(1).filter(r => r[2] === key);
    assert.equal(rows.length, [24, 46, 44][i]);
    if (slug === "challenge") assert.ok(rows.every(row => row[8] === "AI Realtor Challenge" && row[9] === row[8]));
    rows.forEach(([date, , , session, time, status, webinar, occurrence], j) => {
      assert.ok(sql.includes("('" + slug + "', '" + date + "', '" + occurrence + "')"));
      assert.ok(sql.split("\n").some(line => line.startsWith("  ('" + slug + "',") && line.includes("'" + webinar + "')")));
      assert.equal(status, "On");
      assert.equal(session, key === "challenge" ? (j % 2 ? "d2" : "d1") : "");
      assert.equal(time, "19:00");
    });
  }
});

test("108 original 7 PM Eastern IDs across DST and six moved dates with their original IDs", () => {
  // Snapshot invariant only. The running app must never infer a date from an occurrence ID.
  const moved = new Map([
    ["ailg_live/2027-07-08", "1814914800000"],
    ["ailg_live/2027-11-30", "1827014400000"],
    ["ailg_live/2027-12-14", "1828224000000"],
    ["kai_live/2027-03-18", "1805324400000"],
    ["challenge/2027-12-06", "1827532800000"],
    ["challenge/2027-12-07", "1827619200000"],
  ]);
  for (const [date, , funnel, , , , , id] of sessions.slice(1)) {
    const key = funnel + "/" + date;
    const [year, month, day] = date.split("-").map(Number);
    const original = String(+zoned(year, month, day, 19, 0, "America/New_York"));
    assert.equal(id, moved.get(key) ?? original, key);
    if (moved.delete(key)) assert.notEqual(id, original, key);
  }
  assert.equal(moved.size, 0);
});

test("protected Zoom check uses the actual moved day and opaque ID even after a date edit", () => {
  const i = sessions.findIndex(row => row[0] === "2027-07-08");
  const row = [...sessions[i]];
  assert.deepEqual([row[1], row[7]], ["Thursday", "1814914800000"]);
  const formula = row[18];
  const n = i + 1;
  assert.equal(formula, `=IF(AND(A${n}="2027-07-08",C${n}="ailg_live",E${n}="19:00",G${n}="86531146094",H${n}="1814914800000"),"OK","Zoom says 2027-07-08 19:00 ET (86531146094/1814914800000)")`);
  assert.deepEqual(requests.find(r => "addProtectedRange" in r)?.addProtectedRange?.protectedRange.range, { sheetId: 5401, startColumnIndex: 18, endColumnIndex: 19 });
  const matches = () => [...formula.matchAll(/([A-Z])\d+="([^"]+)"/g)].every(([, col, value]) => row[col.charCodeAt(0) - 65] === value);
  assert.ok(matches());
  row[0] = "2027-07-09";
  assert.ok(!matches());
  assert.equal(row[7], "1814914800000");
});

test("renamed Zoom exports keep every Challenge occurrence and the same directory labels", () => {
  const current = structuredClone(snapshot);
  const challenge = current["2-Day Challenge"];
  delete current["2-Day Challenge"];
  for (const name of ["AI Realtor Challenge", "AI Realtor Challenge: Day 1 + Day 2"]) {
    assert.deepEqual(seedDirectory({ ...current, [name]: challenge }).requests, requests);
  }
});

test("reject incomplete or duplicate snapshots", () => {
  const bad = structuredClone(snapshot);
  const dates = bad["AILG Live"].occurrences;
  dates["2027-01-05"] = dates["2027-01-19"];
  assert.throws(() => seedDirectory(bad), /count/);
  delete dates["2027-01-05"];
  assert.throws(() => seedDirectory(bad), /count/);
});

const env = {
  DIRECTORY_SHEET_ID: "fixture", DIRECTORY_CLIENT_ID: "fixture",
  DIRECTORY_REFRESH_TOKEN: "fixture", DIRECTORY_CLIENT_SECRET: "fixture",
  ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture",
};

function fixture(now = Date.parse("2026-12-28")) {
  const sheet = structuredClone(sessions);
  for (const row of sheet.slice(1)) row[18] = "OK";
  const config = structuredClone(funnels);
  const webinars = [...new Map(sheet.slice(1).map(row => [row[2], row[6]])).entries()].map(([name, zoom_webinar_id]) => ({
    slug: name === "ailg_live" ? "ailg-l" : name.replace("_", "-"), zoom_webinar_id,
  }));
  const windows = sheet.slice(1).map(row => {
    const [, month, day] = row[0].split("-").map(Number);
    return { id: row[6], occurrence_id: row[7], start_time: zoned(2027, month, day, 19, 0, "America/New_York").toISOString(), duration: row[3] === "d2" ? 90 : 120 };
  });
  const claims = new Set<string>();
  const writes: { p_sessions: Record<string, string>[]; p_funnels: Record<string, string | number>[] }[] = [];
  const f = { sheet, config, windows, writes, calls: 0, alerts: 0, title: "Funnel Directory", failure: "", claims };
  const send: typeof fetch = async (input, init) => {
    f.calls++;
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? "GET";
    if (url.host === "db.invalid") {
      if (path.endsWith("/events")) return Response.json(webinars);
      if (path.endsWith("/sync_live_directory")) {
        if (f.failure === "rpc") return Response.json({ message: "collision" }, { status: 409 });
        const payload = JSON.parse(String(init?.body));
        if (f.failure === "occupied" && payload.p_sessions.some((r: Record<string, string>) => r.status === "Vacation" && r.zoom_occurrence_id === "1799193600000")) {
          return Response.json({ code: "P5401", details: "86531146094/1799193600000", message: "Occupied" }, { status: 400 });
        }
        writes.push(payload);
        return Response.json(writes.at(-1)!.p_sessions.length);
      }
      assert.ok(path.endsWith("/live_directory_alerts"));
      if (method === "DELETE") {
        claims.delete(url.searchParams.get("issue")!.slice(3));
        return Response.json([]);
      }
      const { issue } = JSON.parse(String(init?.body));
      if (claims.has(issue)) return Response.json([]);
      claims.add(issue);
      return Response.json([{ issue }]);
    }
    if (url.host === "bridge.invalid") { f.alerts++; return Response.json({ ok: true }); }
    if (path.endsWith("/token")) return Response.json({ access_token: "fake" });
    assert.equal(method, "GET");
    if (url.host === "sheets.googleapis.com") {
      if (f.failure === "deleted") return new Response(null, { status: 404 });
      if (f.failure === "timeout") throw new DOMException("timeout", "TimeoutError");
      return Response.json(path.endsWith("batchGet") ? { valueRanges: [{ values: sheet }, { values: config }] }
        : { properties: { title: f.title } });
    }
    assert.equal(url.host, "api.zoom.us");
    const id = path.split("/").at(-1);
    return Response.json({ id, occurrences: windows.filter(w => w.id === id) });
  };
  const db = createClient("https://db.invalid", "fixture", { global: { fetch: send } });
  return { f, send, run: (config = env) => syncDirectory(db, config, send, now) };
}

// node:test isolates this file. Slack's existing bridge reads these at call time.
process.env.BMS_OPS_URL = "https://bridge.invalid";
process.env.LARRY_BRIDGE_SECRET = "fixture";

test("read-only Sheets and Zoom → 114 verified cache rows", async t => {
  const { f, send, run } = fixture();
  t.mock.method(globalThis, "fetch", send);
  f.config[1][9] = "";
  f.config[2][9] = "42";
  assert.deepEqual(await run(), { ok: true, updated: 114, skipped: [], drift: [] });
  assert.deepEqual(f.writes[0].p_funnels.map(r => r.pitch_offset_min), [65, 42, 65]);
  const rows = f.writes[0].p_sessions;
  assert.equal(rows[0].zoom_starts_at, "2027-01-06T00:00:00.000Z");
  assert.equal(rows.find(r => r.date === "2027-07-08")?.zoom_starts_at, "2027-07-08T23:00:00.000Z");
  assert.equal(f.alerts, 0);
});

test("a two-hour Challenge Day 2 is flagged even when the start matches", async t => {
  const { f, send, run } = fixture();
  t.mock.method(globalThis, "fetch", send);
  const index = f.sheet.findIndex(row => row[3] === "d2");
  f.windows[index - 1].duration = 120;
  assert.deepEqual(await run(), { ok: true, updated: 114, skipped: [], drift: [index + 1] });
  assert.match(f.writes[0].p_sessions[index - 1].zoom_check, /120 min/);
  f.windows[index - 1].duration = 90;
  assert.deepEqual(await run(), { ok: true, updated: 114, skipped: [], drift: [] });
});

test("moved date keeps Zoom identity, Vacation is explicit, skipped rows are reported once", async t => {
  const { f, send, run } = fixture();
  t.mock.method(globalThis, "fetch", send);
  f.sheet[1][0] = "";
  f.sheet[2][2] = "ailg-r";
  f.sheet[3][5] = "Vacation";
  f.sheet[4][0] = "2027-01-14";
  f.sheet[4][5] = "Moved";
  assert.deepEqual(await run(), { ok: true, updated: 112, skipped: [2, 3], drift: [5] });
  assert.equal(f.writes[0].p_sessions[0].status, "Vacation");
  const moved = f.writes[0].p_sessions[1];
  assert.equal(moved.zoom_occurrence_id, f.sheet[4][7]);
  assert.equal(moved.date, "2027-01-14");
  assert.match(moved.zoom_check, /^Zoom says /);
  await run();
  assert.equal(f.alerts, 1);
});

test("rename, deletion, timeout and rejected transaction keep the last good cache and alert once until recovery", async t => {
  const { f, send, run } = fixture();
  t.mock.method(globalThis, "fetch", send);
  await run();
  f.title = "renamed";
  assert.equal((await run()).ok, false);
  f.title = "Funnel Directory";
  for (const failure of ["deleted", "timeout", "rpc"]) {
    f.failure = failure;
    assert.equal((await run()).ok, false);
  }
  assert.equal(f.writes.length, 1);
  assert.equal(f.alerts, 1);
  f.failure = "";
  assert.equal((await run()).ok, true);
  f.windows.pop();
  assert.equal((await run()).ok, false);
  assert.equal(f.alerts, 2);
  assert.equal(f.writes.length, 2);
});

test("duplicate occurrence, invalid date or pitch and missing headers abort before the RPC", async t => {
  const { f, send, run } = fixture();
  t.mock.method(globalThis, "fetch", send);
  f.sheet.push(f.sheet[1]);
  assert.equal((await run()).ok, false);
  f.sheet.pop();
  f.sheet[1][0] = "2027-02-31";
  assert.equal((await run()).ok, false);
  f.sheet[1][0] = "2027-01-05";
  f.config[1][9] = "-2";
  assert.equal((await run()).ok, false);
  f.config[1][9] = "65";
  f.sheet[0].pop();
  assert.equal((await run()).ok, false);
  assert.equal(f.writes.length, 0);
});

test("occupied Vacation preserves the seat, applies other rows and alerts once until resolved", async t => {
  const { f, run, send } = fixture();
  t.mock.method(globalThis, "fetch", send);
  f.sheet[1][5] = f.sheet[2][5] = "Vacation";
  f.failure = "occupied";
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await run(), { ok: true, updated: 113, skipped: [], drift: [], occupied: ["ailg-l 2027-01-05"] });
    assert.ok(!f.writes[i].p_sessions.some(r => r.zoom_occurrence_id === "1799193600000"));
    assert.equal(f.writes[i].p_sessions[0].status, "Vacation");
  }
  assert.equal(f.alerts, 1);
  assert.ok(f.claims.has("vacation"));
  f.sheet[1][5] = "On";
  assert.deepEqual(await run(), { ok: true, updated: 114, skipped: [], drift: [] });
  assert.ok(!f.claims.has("vacation"));
});

test("past and other-year rows cannot block a future session with the same ID", async t => {
  const { f, run, send } = fixture(Date.parse("2027-01-05T19:00:00-05:00"));
  t.mock.method(globalThis, "fetch", send);
  for (const date of ["2026-12-31", "2027-01-04", "2028-01-01", "2028-03-04"]) {
    const ignored = [...f.sheet[2]];
    ignored[0] = date;
    ignored[4] = "";
    f.sheet.push(ignored);
  }
  assert.deepEqual(await run(), { ok: true, updated: 113, skipped: [], drift: [] });
  assert.ok(f.writes[0].p_sessions.every(r => r.date > "2027-01-05" && r.date.startsWith("2027-")));
  assert.equal(f.alerts, 0);
});

test("a Dec 31 occurrence moved to Jan 1 keeps the original Zoom ID and window", async t => {
  const { f, run, send } = fixture();
  t.mock.method(globalThis, "fetch", send);
  f.windows[0].start_time = "2028-01-01T00:00:00.000Z";
  f.sheet[1][0] = "2028-01-01";
  f.sheet[1][5] = "Moved";
  assert.deepEqual(await run(), { ok: true, updated: 114, skipped: [], drift: [2] });
  const first = f.writes[0].p_sessions[0];
  assert.equal(first.date, "2028-01-01");
  assert.equal(first.zoom_occurrence_id, f.windows[0].occurrence_id);
  assert.equal(first.zoom_starts_at, f.windows[0].start_time);
});
