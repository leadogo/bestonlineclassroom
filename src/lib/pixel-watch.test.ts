import { test } from "node:test";
import assert from "node:assert/strict";
import { buyersByHour, dailyLineDue, dailyNotice, metaPurchasesByHour, missingNotice, settledHour } from "./pixel-watch.ts";
import { noticeIssues, renderNotice } from "./slack.ts";

test("settled hour: each hour is checked once, by the run 1h30m after it starts", () => {
  assert.equal(settledHour(new Date("2026-12-07T10:30:20Z"))?.toISOString(), "2026-12-07T09:00:00.000Z");
  assert.equal(settledHour(new Date("2026-12-07T10:00:20Z")), null, "the :00 run skips (that hour is checked at :30)");
  assert.equal(settledHour(new Date("2026-12-07T10:59:00Z"))?.toISOString(), "2026-12-07T09:00:00.000Z");
});

test("Meta's Purchases and our buyers per hour", () => {
  const body = { data: [
    { start_time: "2026-12-07T07:00:00+0000", data: [{ value: "PageView", count: 15 }, { value: "Purchase", count: 1 }] },
    { start_time: "2026-12-07T08:00:00+0000", data: [{ value: "PageView", count: 6 }] },
    { start_time: "junk", data: [{ value: "Purchase", count: 9 }] },
  ] };
  const m = metaPurchasesByHour(body);
  assert.equal(m.get("2026-12-07T07:00:00.000Z"), 1);
  assert.equal(m.get("2026-12-07T08:00:00.000Z"), 0);
  assert.equal(m.size, 2);
  assert.equal(metaPurchasesByHour({ error: { message: "x" } }).size, 0);
  const b = buyersByHour(["2026-12-07T07:40:48+00:00", "2026-12-07T07:59:59Z", "2026-12-07T08:00:00Z", null]);
  assert.deepEqual([...b], [["2026-12-07T07:00:00.000Z", 2], ["2026-12-07T08:00:00.000Z", 1]]);
});

test("alert only when Meta has fewer Purchases than buyers; notices pass the bridge lint", () => {
  const hour = new Date("2026-12-07T07:00:00Z");
  assert.equal(missingNotice(hour, 1, 1), null);
  assert.equal(missingNotice(hour, 0, 0), null);
  assert.equal(missingNotice(hour, 1, 2), null);
  const n = missingNotice(hour, 2, 1)!;
  assert.match(renderNotice(n), /Purchase pixel missing/);
  assert.match(renderNotice(n), /2 buyers · 1 Meta Purchase · hour 1:00 AM CT/);
  assert.deepEqual(noticeIssues(n), []);
  assert.match(renderNotice(dailyNotice(3, 3)), /Purchase pixel OK/);
  assert.match(renderNotice(dailyNotice(3, 1)), /short/);
  assert.deepEqual(noticeIssues(dailyNotice(0, 0)), []);
  assert.deepEqual(noticeIssues(dailyNotice(3, 1)), []);
});

test("the daily line: the 8:00–8:29 AM Central run only", () => {
  assert.equal(dailyLineDue(new Date("2026-12-07T14:00:30Z")), true, "8:00 AM CST");
  assert.equal(dailyLineDue(new Date("2026-12-07T14:30:30Z")), false);
  assert.equal(dailyLineDue(new Date("2026-12-07T13:00:30Z")), false);
});
