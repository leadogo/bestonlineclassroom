import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySale, countIn, dailyLineDue, dailyNotice, expectedFromHyros, hyrosTime, metaShortNotice, parseHyrosSales, purchasesBySource, runWatch, saleNotice, saleSlot, settledHour, type HyrosSale, type KitSaleRow } from "./pixel-watch.ts";
import { noticeIssues, renderNotice, type Notice } from "./slack.ts";

const T = (iso: string) => Date.parse(iso);
const sale = (orderId: string, iso: string, ad: string | null, email = "ana@example.com"): HyrosSale => ({ orderId, at: T(iso), ad, email });

test("Hyros dates and the sales page: errors (even with HTTP 200) are null", () => {
  assert.equal(hyrosTime("Thu Dec 10 01:28:57 UTC 2026"), T("2026-12-10T01:28:57Z"));
  assert.equal(hyrosTime("Mon Dec 07 05:33:11 UTC 2026"), T("2026-12-07T05:33:11Z"));
  assert.ok(Number.isNaN(hyrosTime("nope")));
  const s = parseHyrosSales({ result: [
    { orderId: "pay_1", creationDate: "Wed Dec 09 14:57:11 UTC 2026", lastSource: { sourceLinkAd: { name: "JULY20-A7 Bridge" } }, lead: { email: "Ana@Example.com " } },
    { orderId: "ch_x", creationDate: "Wed Dec 09 20:18:24 UTC 2026", lastSource: { sourceLinkAd: null }, lead: { email: "b@x.co" } },
    { creationDate: "Wed Dec 09 20:18:24 UTC 2026" },
  ] })!;
  assert.deepEqual(s.map((x) => [x.orderId, x.ad, x.email]), [["pay_1", "JULY20-A7 Bridge", "ana@example.com"], ["ch_x", null, "b@x.co"]]);
  assert.equal(parseHyrosSales({ result: "ERROR", message: ["Forbidden"] }), null);
  assert.equal(parseHyrosSales(null), null);
});

test("classify: ok / no_order / duplicate (frea-kit prefix) / no_ad / other email with and without an ad", () => {
  const at = "2026-12-09T14:57:11Z";
  assert.deepEqual(classifySale("pay_1", "ana@example.com", [sale("pay_1", at, "A7")]), { verdict: "ok", otherEmail: false });
  assert.deepEqual(classifySale("pay_1", "ana@example.com", []), { verdict: "no_order", otherEmail: false });
  assert.equal(classifySale("pay_1", "ana@example.com", [sale("pay_1", at, "A7"), sale("frea-kit-pay_1", at, null)]).verdict, "duplicate");
  assert.deepEqual(classifySale("pay_1", "ana@example.com", [sale("pay_1", at, null)]), { verdict: "no_ad", otherEmail: false });
  assert.deepEqual(classifySale("pay_1", "ANA@example.com", [sale("pay_1", at, "A7", "ana.work@example.com")]), { verdict: "ok", otherEmail: true });
  assert.deepEqual(classifySale("pay_1", "ana@example.com", [sale("pay_1", at, null, "ana.work@example.com")]), { verdict: "no_ad", otherEmail: true });
  assert.equal(saleNotice({ firstName: "Ana", email: "ana@example.com", paymentId: "pay_1", verdict: "ok", otherEmail: true }), null, "other email alone is no alert");
  const n = saleNotice({ firstName: "Joanne", email: "j@x.co", paymentId: "pay_7z", verdict: "no_ad", otherEmail: true })!;
  assert.match(renderNotice(n), /Kit sale not tied to an ad in Hyros[\s\S]*Joanne · j@x\.co · Hyros order not tied to an ad \(paid with another email\)[\s\S]*pay_7z/);
  assert.deepEqual(noticeIssues(n), []);
});

test("the sale slot checks each sale exactly once across consecutive 30-minute runs, late runs included", () => {
  const runs = ["10:00:20", "10:30:20", "11:00:40", "11:31:10"].map((h) => saleSlot(new Date(`2026-12-09T${h}Z`)));
  assert.deepEqual(runs.map((r) => [r.from.toISOString().slice(11, 16), r.to.toISOString().slice(11, 16)]), [["09:00", "09:30"], ["09:30", "10:00"], ["10:00", "10:30"], ["10:30", "11:00"]]);
  const late = saleSlot(new Date("2026-12-09T10:29:00Z"));
  assert.equal(late.from.toISOString(), "2026-12-09T09:00:00.000Z", "a :00 run up to 29 min late checks the same slot");
});

test("the Meta hour is checked once, 3 hours after it ends", () => {
  assert.equal(settledHour(new Date("2026-12-09T13:00:20Z"))?.toISOString(), "2026-12-09T09:00:00.000Z");
  assert.equal(settledHour(new Date("2026-12-09T13:30:20Z")), null);
  assert.equal(settledHour(new Date("2026-12-09T13:29:00Z"))?.toISOString(), "2026-12-09T09:00:00.000Z");
});

test("expected from Hyros counts only sales tied to an ad, inside [from, to); server vs browser Purchases", () => {
  const hs = [sale("pay_a", "2026-12-09T09:10:00Z", "A7"), sale("ch_b", "2026-12-09T09:20:00Z", "JULY20-A7"), sale("ch_c", "2026-12-09T09:30:00Z", null), sale("pay_d", "2026-12-09T10:00:00Z", "A7")];
  assert.equal(expectedFromHyros(hs, new Date("2026-12-09T09:00:00Z"), new Date("2026-12-09T10:00:00Z")), 2);
  const { server, browser } = purchasesBySource({ data: [
    { start_time: "2026-12-09T09:00:00+0000", data: [{ value: "SERVER", count: 2 }] },
    { start_time: "2026-12-09T12:00:00+0000", data: [{ value: "BROWSER", count: 5 }, { value: "SERVER", count: 1 }] },
  ] });
  assert.equal(countIn(server, new Date("2026-12-09T09:00:00Z"), new Date("2026-12-09T13:00:00Z")), 3);
  assert.equal(countIn(browser, new Date("2026-12-09T09:00:00Z"), new Date("2026-12-09T13:00:00Z")), 5, "phantom browser fires counted apart");
  assert.equal(metaShortNotice(new Date("2026-12-09T09:00:00Z"), 2, 2), null);
  const short = metaShortNotice(new Date("2026-12-09T09:00:00Z"), 3, 1)!;
  assert.match(renderNotice(short), /Meta short on Purchases[\s\S]*3 expected from Hyros · 1 received · 3:00 AM–4:00 AM CT/);
  assert.deepEqual(noticeIssues(short), []);
});

test("the 8 AM line: clean, short and failed", () => {
  const base = { kitSales: 5, onceWithAd: 5, otherEmail: 1, metaGot: 9, metaExpected: 9, browser: 0, failures: [], hyrosOff: false };
  const ok = dailyNotice(base);
  assert.equal(ok.kind, "receipt");
  assert.match(renderNotice(ok), /Purchase signal OK[\s\S]*Kit sales 24h: 5 · once in Hyros \+ ad: 5 · other email: 1 · Meta got 9 of 9 expected \(all products\) · browser Purchases: 0/);
  const short = dailyNotice({ ...base, onceWithAd: 4, metaGot: 7 });
  assert.equal(short.kind, "alert");
  assert.match(short.headline, /short/);
  const failed = dailyNotice({ ...base, failures: ["2026-12-09T13:00Z hyros: Error: Hyros 401"] });
  assert.match(renderNotice(failed), /failed runs[\s\S]*1 failed run: .*Hyros 401/);
  assert.match(renderNotice(dailyNotice({ ...base, hyrosOff: true })), /HYROS_API_KEY is not set/);
  for (const n of [ok, short, failed]) assert.deepEqual(noticeIssues(n), []);
  assert.equal(dailyLineDue(new Date("2026-12-09T14:00:30Z")), true, "8:00 AM CST");
  assert.equal(dailyLineDue(new Date("2026-12-09T14:30:30Z")), false);
});

test("a run: a Hyros ERROR body is a recorded failure and the Meta part of the 8 AM line still runs", async () => {
  const posts: Notice[] = [];
  const failures: string[] = [];
  let metaCalls = 0;
  const deps = {
    hyrosKey: "k",
    hyros: async () => ({ result: "ERROR", message: ["Forbidden"] }),
    meta: async () => { metaCalls++; return { data: [{ start_time: "2026-12-08T20:00:00+0000", data: [{ value: "SERVER", count: 3 }, { value: "BROWSER", count: 2 }] }] }; },
    sales: async (): Promise<KitSaleRow[]> => [{ paymentId: "pay_1", purchasedAt: T("2026-12-08T20:10:00Z"), firstName: "Ana", email: "ana@example.com" }],
    post: async (n: Notice) => (posts.push(n), true),
    failures,
  };
  const out = await runWatch(new Date("2026-12-09T14:00:30Z"), deps);
  assert.equal((out.errors as string[]).length, 1);
  assert.match((out.errors as string[])[0], /hyros: Error: Hyros answered with an error/);
  assert.equal(metaCalls, 1, "the daily Meta read still ran");
  const d = out.daily as { metaGot: number; browser: number; kitSales: number; onceWithAd: number };
  assert.deepEqual([d.kitSales, d.onceWithAd, d.metaGot, d.browser], [1, 0, 3, 2]);
  assert.equal(posts.length, 1);
  assert.match(posts[0].headline, /failed runs/);
  assert.equal(failures.length, 0, "the 8 AM line reported them, so the list is cleared");
});

test("a run: a no_ad sale 30–60 min old posts one alert; dry posts nothing; sales before Dec 8 are ignored", async () => {
  const mk = (dry: boolean) => {
    const posts: Notice[] = [];
    return { posts, run: runWatch(new Date("2026-12-09T15:30:20Z"), {
      hyrosKey: "k",
      hyros: async () => ({ result: [{ orderId: "pay_9", creationDate: "Wed Dec 09 14:40:00 UTC 2026", lastSource: {}, lead: { email: "ana@example.com" } }] }),
      meta: async () => ({ data: [] }),
      sales: async (): Promise<KitSaleRow[]> => [
        { paymentId: "pay_9", purchasedAt: T("2026-12-09T14:40:00Z"), firstName: "Ana", email: "ana@example.com" },
        { paymentId: "pay_old", purchasedAt: T("2026-12-07T14:40:00Z"), firstName: "Old", email: "o@x.co" },
      ],
      post: async (n: Notice) => (posts.push(n), true),
      failures: [],
    }, dry) };
  };
  const live = mk(false); const out = await live.run;
  assert.deepEqual(out.sales, [{ payment: "pay_9", verdict: "no_ad", otherEmail: false }]);
  assert.equal(live.posts.length, 1);
  assert.match(live.posts[0].headline, /not tied to an ad/);
  const dry = mk(true); await dry.run;
  assert.equal(dry.posts.length, 0);
});

test("a run: Hyros answering with an empty page is one failure, never a no_order alert per sale", async () => {
  const posts: Notice[] = [];
  const out = await runWatch(new Date("2026-12-09T15:30:20Z"), {
    hyrosKey: "k",
    hyros: async () => ({ result: [] }),
    meta: async () => ({ data: [] }),
    sales: async (): Promise<KitSaleRow[]> => [{ paymentId: "pay_9", purchasedAt: T("2026-12-09T14:40:00Z"), firstName: "Ana", email: "ana@example.com" }],
    post: async (n: Notice) => (posts.push(n), true),
    failures: [],
  });
  assert.match((out.errors as string[])[0], /Hyros returned no sales/);
  assert.equal(posts.length, 0);
});
