import { test } from "node:test";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { fulfillVip, vipRequest } from "./challenge-vip.ts";
import { contentReady, vipAsset, vipEmail, vipHeadline } from "./vip-assets.ts";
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
    zoom_id: null, zoom_url: null, refunded_at: null as string | null, cancelled_at: null,
    sale: null, welcome: null, recordings: null, refund: null,
  };
  const data: Record<string, unknown> = row;
  const videos = [{ session_date: row.seat_date, recording_url: "https://example.invalid/1" }];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    if (pathname.endsWith("/challenge_vip_seat")) return Response.json([{ day2_id: "seat", purchased: true }]);
    if (pathname.endsWith("/live_sessions")) {
      assert.equal(q.get("event_id"), "eq.challenge");
      assert.equal(q.get("session_date"), "in.(2027-01-11,2027-01-12)");
      return Response.json(videos);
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
  const state = { timeout: false, cancelFailed: false };
  const api = {
    mail: async (m: Parameters<typeof sendEmail>[0]) => { mail.push(m); return { ok: !state.timeout }; },
    notice: async (...[channel, notice]: Parameters<typeof postNotice>) => {
      assert.equal(channel, "C087WRUKNBB");
      assert.doesNotMatch(JSON.stringify(notice), /<!|link_names|@|tk=/);
      slack.push(notice.headline);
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
  return { db, row, videos, mail, slack, zoom, state, url, run: () => fulfillVip(db,id,api) };
}

test("concurrent Whop deliveries, personal access, then one email only after both cohort recordings exist", async () => {
  const { row, db, videos, mail, slack, zoom, run, url } = fixture();
  await Promise.all([run(),run()]);
  await run();
  assert.deepEqual(zoom, ["approve"]);
  assert.deepEqual(slack, ["VIP · Challenge · $29.97 · Ana"]);
  assert.equal(mail.length, 1);
  assert.equal(mail[0].to,row.email);
  assert.equal(mail[0].trackLinks,false);
  assert.equal(mail[0].text.split("/vip/" + token + "/").length,10);
  assert.doesNotMatch(mail[0].html, /tk=|day1|day2|zoom\.us/);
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
  assert.match(slack[1], /Refund · VIP/);
});

test("uncertain send is held for reconciliation across retries", async () => {
  const { run, state, row, mail, slack } = fixture();
  state.timeout = true;
  await assert.rejects(run());
  state.timeout = false;
  row.due_at = now(-1);
  await assert.rejects(run());
  assert.equal(mail.length,1);
  assert.equal(slack.length,1);
});

test("promo label, no unsafe Slack content, DST and missing delivery assets", () => {
  const { row } = fixture();
  assert.equal(contentReady({}),false);
  assert.match(vipHeadline({ buyer: "Ana", cents: 0 },false),/TEST/);
  assert.doesNotMatch(vipHeadline({ buyer: "<!here>\\nhttps://example.invalid", cents: 2997 },false), /<!|https:|@/);
  for (const starts_at of ["2027-01-13T02:00:00Z","2027-03-24T01:00:00Z"]) {
    assert.match(vipEmail({ ...row, starts_at },false).text,/9:00 PM ET/);
  }
});
