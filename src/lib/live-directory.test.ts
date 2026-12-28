import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { seedDirectory } from "../../scripts/seed-directory.mjs";
import { zoned } from "./tz.ts";

const snapshot = JSON.parse(readFileSync(new URL("./fixtures/zoom-2027.json", import.meta.url), "utf8"));
const { requests } = seedDirectory(snapshot);
type Cell = { userEnteredValue: { stringValue?: string; formulaValue?: string } };
const [sessions, funnels]: string[][] = requests.flatMap(r => "updateCells" in r && r.updateCells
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
    rows.forEach(([date, , , session, time, status, webinar, occurrence], j) => {
      assert.ok(sql.includes("('" + slug + "', '" + date + "', '" + occurrence + "')"));
      assert.ok(sql.split("\n").some(line => line.startsWith("  ('" + slug + "',") && line.includes("'" + webinar + "')")));
      assert.equal(status, "On");
      assert.equal(session, key === "challenge" ? (j % 2 ? "d2" : "d1") : "");
      assert.equal(time, "19:00");
    });
  }
  assert.equal(zoned(2027, 1, 5, 19, 0, "America/New_York").getUTCHours(), 0);
  assert.equal(zoned(2027, 7, 8, 19, 0, "America/New_York").getUTCHours(), 23);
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

test("reject incomplete or duplicate snapshots", () => {
  const bad = structuredClone(snapshot);
  const dates = bad["AILG Live"].occurrences;
  dates["2027-01-05"] = dates["2027-01-19"];
  assert.throws(() => seedDirectory(bad), /count/);
  delete dates["2027-01-05"];
  assert.throws(() => seedDirectory(bad), /count/);
});
