import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { fulfillVip, occurrenceCache, sendMissingGuide, vipRequest } from "./challenge-vip.ts";
import { contentReady, guideReady, vipAsset, vipEmail, vipHeadline } from "./vip-assets.ts";
import type { sendEmail } from "./postmark.ts";
import type { postNotice } from "./slack.ts";

const id = "pay_fixture", token = "a".repeat(64);
const rid = "11111111-2222-3333-4444-555555555555";
const now = (diff = 0) => new Date(Date.now() + diff).toISOString();
function fixture() {
  const row = {
    token, payment_id: id, rid, email: "ana@example.invalid", buyer: "Ana Jones", cents: 2997,
    seat_date: "2027-01-11", day2: "2027-01-12", starts_at: now(60000), event_id: "challenge", day2_id: "seat",
    meeting_id: "123456789", occurrence_id: "1234", due_at: now(-1), lease_until: null,
    zoom_attempts: 0, zoom_id: null, zoom_url: null, refunded_at: null as string | null, cancelled_at: null,
    sale: null as string | null, welcome: null as string | null, recordings: null as string | null,
    refund: null as string | null, needs_refund: null as string | null, alert_claimed_at: null,
    alert_sent_at: null, guide: null, day2_start: now(30000),
  };
  const data: Record<string, unknown> = row;
  const state = { timeout: false, cancelFailed: false, recorded: false, purchased: false, missing: false, day2Running: false };
  const alerts: string[] = [];
  const videos = [{ session_date: row.seat_date, recording_url: "https://example.invalid/1" }];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    if (pathname.endsWith("/challenge_vip_seat")) return Response.json(state.missing ? []
      : [{ day2_id: "seat", purchased: state.purchased, starts_at: row.starts_at, day2_start: row.day2_start }]);
    if (pathname.endsWith("/record_challenge_vip")) {
      const { p_payment, p_purchase } = JSON.parse(String(init?.body));
      assert.equal(p_payment, id);
      if (!state.recorded) Object.assign(row, p_purchase);
      state.recorded = true;
      return Response.json(true);
    }
    if (pathname.endsWith("/live_sessions")) {
      assert.equal(q.get("event_id"), "eq.challenge");
      assert.equal(q.get("session_date"), "in.(" + row.seat_date + "," + row.day2 + ")");
      const ended = q.get("ends_at")?.startsWith("lte.");
      return Response.json(state.day2Running && ended ? videos.slice(0,1) : videos);
    }
    assert.ok(pathname.endsWith("/challenge_vip"));
    for (const [field, filter] of q) {
      if (filter.startsWith("eq.") && String(data[field]) !== filter.slice(3)) return Response.json([]);
      if (filter === "is.null" && data[field] != null) return Response.json([]);
      if (filter === "not.is.null" && data[field] == null) return Response.json([]);
    }
    if (q.has("or") && (row.lease_until || !row.due_at || row.due_at > now())) return Response.json([]);
    if (init?.body) Object.assign(row, JSON.parse(String(init.body)));
    const single = new Headers(init?.headers).get("accept")?.includes("vnd.pgrst.object");
    return Response.json(single ? row : [row]);
  } } });
  const url = "https://zoom.us/j/123456789?tk=private";
  const mail: Parameters<typeof sendEmail>[0][] = [], slack: string[] = [], zoom: string[] = [];
  const api = {
    mail: async (m: Parameters<typeof sendEmail>[0]) => { mail.push(m); return { ok: !state.timeout }; },
    notice: async (...[channel, notice]: Parameters<typeof postNotice>) => {
      assert.equal(channel, "C087WRUKNBB");
      assert.doesNotMatch(JSON.stringify(notice), /<!|link_names|@|tk=/);
      if (notice.kind === "alert") {
        assert.equal(notice.headline, "AI Realtor Challenge VIP payment needs review");
        alerts.push(notice.note!);
      } else slack.push(notice.headline);
      return { ok: true };
    },
    zoom: () => ({
      occurrence: async () => row,
      registration: () => ({
        approve: async (save: (id: string) => Promise<void>) => { zoom.push("approve"); await save("registrant"); return url; },
        cancel: async () => { if (state.cancelFailed) throw Error("timeout"); zoom.push("cancel"); },
      }),
    }),
  };
  return { db, row, videos, mail, slack, alerts, api, zoom, state, url, run: () => fulfillVip(db,id,api) };
}

test("concurrent Whop deliveries, personal access, then one email only after both cohort recordings exist", async () => {
  const { row, db, videos, mail, slack, zoom, run, url } = fixture();
  await Promise.all([run(),run()]);
  await run();
  assert.deepEqual(zoom, ["approve"]);
  assert.deepEqual(slack, ["VIP · AI Realtor Challenge · $29.97 · Ana"]);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to,row.email);
  assert.equal(mail[0].trackLinks,false);
  assert.equal(mail[0].text.split("/vip/" + token + "/").length,8);
  assert.doesNotMatch(mail[0].html, /tk=|day1|day2|zoom\.us|guide|workshop/i);
  assert.deepEqual(await vipAsset(db,token,"zoom"), { url });
  assert.equal(await vipAsset(db,"b".repeat(64),"zoom"),null);
  assert.equal(await vipAsset(db,token,"constructor"),null);
  assert.match((await vipAsset(db,token,"prompts"))!.text!, /6\. Make a social post/);
  const link = { action: "link", rid, date: row.seat_date };
  assert.deepEqual(await vipRequest(db,link), { ok: true, link: "/vip/" + token + "/zoom" });
  assert.deepEqual(await vipRequest(db,{ ...link, rid: rid.replace("111","999") }), { ok: true, link: null });
  assert.equal(await vipAsset(db,token,"day1"),null);
  row.starts_at = row.due_at = now(-1);
  await run();
  assert.equal(mail.length,1);
  videos.push({ session_date: row.day2, recording_url: "https://example.invalid/2" });
  row.due_at = now(-1);
  await run();
  await run();
  assert.equal(mail.length,2);
  assert.match(mail[1].text, /Day 1 workshop recording/);
  assert.match(mail[1].text,/\/day1[\s\S]+\/day2/);
  assert.deepEqual(await vipAsset(db,token,"day2"), { url: videos[1].recording_url });
  assert.equal(slack.length,1);
});

test("refund revokes before Zoom cancellation, retries only unfinished work, never sends recordings", async () => {
  const { db, row, state, run, mail, slack, zoom } = fixture();
  row.buyer = "Ana<!channel> <@everyone>";
  await run();
  row.due_at = row.refunded_at = now(-1);
  state.cancelFailed = true;
  await assert.rejects(run());
  for (const key of ["zoom","day1","prompts","vault"]) assert.equal(await vipAsset(db,token,key),null);
  state.cancelFailed = false;
  row.due_at = now(-1);
  await run();
  await run();
  assert.equal(mail.length,1);
  assert.deepEqual(zoom, ["approve","cancel"]);
  assert.equal(slack.length,2);
  assert.match(slack[1], /Refund · VIP · AI Realtor Challenge/);
});

test("uncertain send alerts once per payment, leaves the reservation and unschedules the worker", async () => {
  const { run, state, row, mail, slack, alerts } = fixture();
  state.timeout = true;
  await run();
  assert.equal(row.welcome, "reserved");
  assert.equal(row.due_at, null);
  state.timeout = false;
  row.due_at = now(-1);
  await run();
  assert.equal(row.due_at, null);
  assert.equal(mail.length,1);
  assert.equal(slack.length,1);
  assert.deepEqual(alerts, ["pay_fixture · Check welcome delivery"]);
  assert.ok(row.alert_sent_at);
});

test("a stale reserved slot stops the worker without sending again, even on a repeated webhook", async () => {
  for (const key of ["welcome","sale","recordings","refund"] as const) {
    const { row, run, mail, slack, alerts } = fixture();
    row[key] = "reserved";
    if (key === "refund") row.refunded_at = now(-1);
    await Promise.all([run(),run()]);
    await run();
    assert.equal(row.due_at, null);
    assert.equal(mail.length + slack.length, 0);
    assert.deepEqual(alerts, ["pay_fixture · Check " + key + " delivery"]);
  }
});

test("bad proof, wrong amount, missing seat, late payment and duplicate all store one alert without granting access", async () => {
  for (const reason of ["invalid_proof","invalid_amount","invalid_buyer","unknown_seat","late_payment","duplicate","unavailable"]) {
    const { db, row, state, api, alerts, mail, slack, zoom } = fixture();
    state.missing = reason === "unknown_seat";
    state.purchased = reason === "duplicate";
    if (reason === "late_payment") row.day2_start = now(-1); // The VIP meeting is still in the future.
    const action = reason.startsWith("invalid_") ? "reconcile" : "paid";
    const input = { id, rid, action, reason, date: row.seat_date, name: "<!channel>", email: row.email, cents: 2997 };
    for (let i=0; i<2; i++) assert.deepEqual(await vipRequest(db,input,api), { ok: true, handled: true });
    assert.equal(row.needs_refund,reason);
    assert.equal(row.due_at,null);
    assert.ok(row.alert_sent_at);
    assert.equal(alerts.length,1);
    assert.match(alerts[0], /pay_fixture · Check for refund/);
    assert.doesNotMatch(alerts[0], /<!|@|channel/);
    assert.equal(mail.length + slack.length + zoom.length,0);
    assert.equal(await vipAsset(db,token,"prompts"),null);
  }
});

test("a persistent Zoom failure ends in one manual review after bounded retries", async () => {
  const { row, run, api, alerts, mail } = fixture();
  api.zoom = () => { throw Error("temporary outage"); };
  for (let i=0; i<3; i++) {
    row.due_at = now(-1);
    await run();
  }
  await run();
  assert.equal(row.zoom_attempts,3);
  assert.equal(row.due_at,null);
  assert.equal(alerts.length,1);
  assert.equal(mail.length,0);
});

test("only shared occurrence readiness is cached for a minute, failures are evicted", async () => {
  let clock = 0, calls = 0;
  const check = occurrenceCache(async () => { calls++; if (calls === 4) throw Error("Zoom"); }, () => clock);
  await Promise.all([check("A","first"),check("A","first")]);
  clock = 59999;
  await check("A","first");
  assert.equal(calls,1);
  clock++;
  await check("A","first");
  await check("A","second");
  assert.equal(calls,3);
  await assert.rejects(check("B","second"));
  await check("B","second");
  assert.equal(calls,5);
});

test("optional guide backfill is separate, idempotent, refund-aware and skipped for new buyers", async t => {
  const previous = process.env.CHALLENGE_GUIDE_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.CHALLENGE_GUIDE_URL;
    else process.env.CHALLENGE_GUIDE_URL = previous;
  });
  process.env.CHALLENGE_GUIDE_URL = "http://invalid.example";
  const old = fixture(), refunded = fixture(), uncertain = fixture();
  await uncertain.run();
  await old.run();
  await refunded.run();
  refunded.row.refunded_at = now(-1);
  assert.doesNotMatch(old.mail[0].text,/guide|workshop/i);
  assert.equal(await sendMissingGuide(old.db,id,old.api),"unavailable");
  assert.equal(guideReady({ CHALLENGE_GUIDE_URL: "https://example.invalid/approved.pdf" }), false);
  process.env.CHALLENGE_GUIDE_URL = "https://thefuturerealestateagent.com/katherine/guide/open";
  assert.equal(guideReady(), true);
  uncertain.state.timeout = true;
  assert.equal(await sendMissingGuide(uncertain.db,id,uncertain.api),"reserved");
  assert.deepEqual(uncertain.alerts, ["pay_fixture · Check guide delivery"]);
  assert.equal(await sendMissingGuide(refunded.db,id,refunded.api),"skipped");
  await Promise.all([sendMissingGuide(old.db,id,old.api),sendMissingGuide(old.db,id,old.api)]);
  assert.equal(old.mail.length,2);
  assert.equal(old.mail[1].trackLinks,false);
  assert.match(old.mail[1].text,/\/guide/);
  assert.doesNotMatch(old.mail[1].text,/approved.pdf|\/zoom|\/prompts/);
  const link = "https://bestonlineclassroom.com/vip/" + token + "/guide";
  assert.ok(old.mail[1].text.includes(link) && old.mail[1].html.includes(link));
  const destination = (await vipAsset(old.db,token,"guide"))!.url!;
  assert.ok(destination.startsWith(process.env.CHALLENGE_GUIDE_URL + "?t=vip.pay_fixture."));
  assert.ok(!destination.includes(token));
  const proof = new URL(destination).searchParams.get("t")!.split(".")[2];
  const check = (value = proof, payment = id) => vipRequest(old.db, { action: "guide", id: payment, proof: value }, old.api);
  assert.deepEqual(await check(), { ok: true, active: true });
  assert.deepEqual(await check("z".repeat(43)), { ok: true, active: false });
  assert.deepEqual(await check(proof, "pay_other"), { ok: true, active: false });
  old.row.needs_refund = "duplicate";
  assert.deepEqual(await check(), { ok: true, active: false });
  old.row.needs_refund = null;
  old.row.refunded_at = now(-1);
  assert.deepEqual(await check(), { ok: true, active: false });
  assert.equal(await vipAsset(refunded.db,token,"guide"),null);
  const fresh = fixture();
  await fresh.run();
  assert.ok(fresh.mail[0].text.includes(link));
  assert.equal(fresh.mail[0].trackLinks, false);
  assert.deepEqual(await vipAsset(fresh.db,token,"guide"), { url: destination });
  assert.equal(await sendMissingGuide(fresh.db,id,fresh.api),"skipped");
  assert.equal(fresh.mail.length,1);
});

test("promo label, no unsafe Slack content, DST and missing delivery assets", () => {
  const { row } = fixture();
  assert.equal(contentReady({}),false);
  assert.match(vipHeadline({ buyer: "Ana", cents: 0 },false),/TEST/);
  assert.doesNotMatch(vipHeadline({ buyer: "<!here>\\nhttps://example.invalid", cents: 2997 },false), /<!|https:|@/);
  for (const starts_at of ["2027-01-13T01:30:00Z","2027-03-24T00:30:00Z"]) {
    assert.match(vipEmail({ ...row, starts_at },"welcome").text,/8:30 PM ET/);
  }
});

test("Classroom independently reviews unapproved zero-dollar charges once before seat lookup", async t => {
  const previous = process.env;
  process.env = { ...previous, CHALLENGE_VIP_FREE_PROMOS: " , FIRST, Test-Only , " };
  t.after(() => { process.env = previous; });
  for (const promo of [undefined, "", "   ", "first-2", "TEST", "first, test-only", 123]) {
    const { db, state, row, api, alerts, mail, slack, zoom } = fixture();
    state.missing = true;
    const input = { action: "paid", id, rid, date: row.seat_date, email: row.email, name: "Ana", cents: 0, promo };
    for (let i = 0; i < 2; i++) await vipRequest(db, input, api);
    assert.equal(row.needs_refund, "invalid_amount");
    assert.equal(row.due_at, null);
    assert.equal(alerts.length, 1);
    assert.equal(mail.length + slack.length + zoom.length, 0);
  }
  const { db, state, row, api } = fixture();
  state.missing = true;
  await vipRequest(db, { action: "paid", id, rid, date: row.seat_date, cents: 0, promo: "  tEsT-oNlY " }, api);
  assert.equal(row.needs_refund, "unknown_seat");
});

test("the welcome subject, copy and personal fields gate checkout alongside the bonuses", () => {
  const url = "https://example.invalid/file";
  const env = { FAST_START_PDF_URL: url, FAST_START_AI_TRAINING_URL: url, VIP_PLANNER_URL: url };
  const copy = { prompts: "pack", cma: "prompt", texts: "texts", subject: "VIP", body: "{{name}} {{start}} {{links}}" };
  assert.equal(contentReady(env, copy), true);
  for (const key of Object.keys(copy)) assert.equal(contentReady(env, { ...copy, [key]: "  " }), false);
  assert.equal(contentReady(env, { ...copy, body: "{{name}} {{start}}" }), false);
  const { row } = fixture();
  const welcome = vipEmail(row, "welcome", false);
  assert.match(welcome.text, /^Hey Ana,/);
  assert.doesNotMatch(welcome.text, /{{|}}/);
  assert.ok(welcome.text.includes("/vip/" + token + "/zoom"));
});

test("only the original active VIP receipt can confirm purchase analytics on retry", async () => {
  const { state, db, api, row } = fixture();
  state.recorded = state.purchased = true;
  row.due_at = now(60000);
  const input = { action: "paid", id, rid, date: row.seat_date, cents: 2997, name: "Ana", email: row.email };
  assert.deepEqual(await vipRequest(db, input, api), { ok: true, handled: true, purchased: true });
  const ack = { ok: true, handled: true };
  assert.deepEqual(await vipRequest(db, { ...input, rid: rid.replace("111","999") }, api), ack);
  row.refunded_at = now();
  assert.deepEqual(await vipRequest(db, input, api), ack);
  row.refunded_at = null;
  row.needs_refund = "duplicate";
  assert.deepEqual(await vipRequest(db, input, api), ack);
});

test("8:30 VIP access cannot release replay links or the recordings email during Day 2", async () => {
  const { row, db, videos, state, mail, run } = fixture();
  row.starts_at = now(-60000);
  state.day2Running = true;
  videos.push({ session_date: row.day2, recording_url: "https://example.invalid/2" });
  await run();
  assert.equal(mail.length, 1);
  assert.equal(await vipAsset(db, token, "day2"), null);
  state.day2Running = false;
  row.due_at = now(-1);
  await run();
  assert.equal(mail.length, 2);
  assert.deepEqual(await vipAsset(db, token, "day2"), { url: videos[1].recording_url });
});

test("ready recordings unlock at the 8:30 Eastern handoff in both seasons", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 0 });
  for (const [day1, day2, handoff] of [
    ["2027-01-11", "2027-01-12", "2027-01-13T01:30:00.000Z"],
    ["2027-03-22", "2027-03-23", "2027-03-24T00:30:00.000Z"],
  ]) {
    t.mock.timers.setTime(Date.parse(handoff) - 1);
    const { row, db, videos, mail, run } = fixture();
    Object.assign(row, { seat_date: day1, day2, starts_at: handoff });
    videos[0].session_date = day1;
    videos.push({ session_date: day2, recording_url: "https://example.invalid/2" });
    await run();
    assert.equal(mail.length, 1);
    assert.equal(row.due_at, handoff);
    assert.equal(await vipAsset(db, token, "day2"), null);
    t.mock.timers.tick(1);
    await run();
    assert.equal(mail.length, 2);
    assert.deepEqual(await vipAsset(db, token, "day2"), { url: videos[1].recording_url });
  }
});
