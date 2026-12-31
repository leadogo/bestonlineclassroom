import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { canPreview, loadControl, trigger, type Confirmation, type Operation } from "./live-control.ts";
import { kaitlyn, runPress, tagSender } from "./live-dispatch.ts";
import { controlPitch } from "./live-pitch.ts";

const day = "2027-01-06";
const at = (seconds: number) => new Date(Date.parse("2027-01-07T00:00Z") + seconds * 1000);
const bot = "11111111-2222-3333-4444-555555555555";
const checkout = "https://checkout.example.invalid/katherine?src=live";
const paused = {

  live_sends_enabled: "1",
  KAI_CHECKOUT_URL: checkout, RECALL_API_KEY: "fixture", AILG_L_PITCH_TAG: "ailg-l_pitch",
  AILG_L_REJOIN_TAG: "ailg-l_resend_join", live_rejoin_enabled: "1",
};
const configured = { ...paused, KAI_PITCH_TAG: "kail_pitch", KAI_REJOIN_TAG: "kail_resend_join",
  KAI_JOIN_FIELD_ID: "101", ACTIVECAMPAIGN_API_URL: "https://fixture.invalid", ACTIVECAMPAIGN_API_KEY: "fixture" };
type Env = Record<string, string | undefined>;

function fixture() {
  const calls: string[] = [], chats: string[] = [], tags: string[] = [], jobs: (() => Promise<void>)[] = [];
  const people = ["present", "test", "blocked", "noConsent", "stop", "absent"].map((id, i) => ({
    id, first_name: id, email: id + "@example.invalid", token: "abcdefghjkmn", phone: "403555010" + i,
    blocked_at: id === "blocked" ? at(0) : null, sms_consent: id !== "noConsent",
  }));
  const optOuts = async () => new Set(["+14035550104"]);
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    const { pathname, searchParams: q } = new URL(String(url));
    const table = pathname.split("/").at(-1)!;
    calls.push(table);
    if (q.has("offset") && q.get("offset") !== "0") return Response.json([]);
    if (table === "kaitlyn_zoom_posts") return Response.json([]);
    if (table === "live_sessions" && init?.method === "PATCH") {
      assert.equal(q.get("kaitlyn_bot_id"), "eq." + bot);
      return Response.json([{ event_id: "kai" }]);
    }
    if (table === "live_sessions") {
      assert.equal(q.get("event.slug"), "eq.kai-live");
      assert.equal(q.get("session_date"), "eq." + day);
      return Response.json([{ event_id: "kai", session_date: day, kaitlyn_bot_id: bot, starts_at: at(0), ends_at: at(7200) }]);
    }
    if (init?.method === "GET") {
      assert.equal(q.get("event_id"), "eq.kai");
      assert.equal(q.get("session_date"), "eq." + day);
    }
    if (table === "live_attendance_events") return Response.json(people.slice(0,-1).map(({ id }) =>
      ({ participant_key: id, registrant_id: id, kind: "join", received_at: at(0) })));
    if (table === "registrants") {
      assert.equal(q.get("source"), "neq.test");
      return Response.json(people.filter(p => p.id !== "test"));
    }
    if (table === "kai_claim_live_send") {
      const claim = JSON.parse(String(init?.body));
      assert.equal(claim.p_event, "kai");
      assert.equal(claim.p_day, day);
      assert.equal(claim.p_bot, bot);
      assert.deepEqual(claim.p_ids, claim.p_action === "remove" ? [] : [claim.p_action === "booking" ? "present" : "absent"]);
      return Response.json({ id: "press", ids: claim.p_chat_only ? [] : claim.p_ids, post_chat: claim.p_action === "booking" });
    }
    if (table === "live_control_presses" || table === "live_control_results") return Response.json([]);
    if (table === "live_send_allowed") return Response.json(true);
    throw Error("Unexpected call " + table);
  } } });
  const read = (env: Env = paused, second = 300) => loadControl(db, day, optOuts, at(second), env, "kai-live");
  const press = (key: Confirmation | null, env: Env = paused, op: Operation | "remove" = "booking", second = 300) =>
    runPress(db, { id: "admin", role: "admin" }, "kai-live", day, op, key, optOuts, job => jobs.push(job), env, {
      bot: (id, remove, flags, store, event) => kaitlyn(id, remove, flags, store, event, async (url, init) => {
        assert.ok(String(url).includes(bot));
        chats.push(remove ? "removed" : JSON.parse(String(init?.body)).message);
        return new Response(null);
      }),
      sender: async (action, flags, _api, _signal, event) => {
        assert.equal(event, "kai-live");
        return async (seat, allowed) => {
          if (!await allowed()) return "skipped";
          tags.push(trigger(action, flags, event) + "/" + seat.id);
          return "tagged";
        };
      },
    }, () => at(second));
  return { calls, chats, tags, jobs, read, press };
}

test("Katherine admin gate, selected room, exact time window and eligible audience", async () => {
  assert.ok(canPreview("admin", "kai-live", undefined));
  assert.ok(!canPreview("moderator", "kai-live", day));
  assert.ok(canPreview("admin", "challenge", day));
  const f = fixture();
  for (const second of [-1801, 10801]) assert.equal((await f.read(paused, second))?.view.feed, "outside");
  for (const second of [-1800, 10800]) assert.equal((await f.read(paused, second))?.view.feed, "zoom");
  const current = await f.read(configured);
  assert.equal(current?.view.room, 5);
  assert.deepEqual(current?.targets.booking.map(s => s.id), ["present"]);
  assert.deepEqual(current?.targets.rejoin.map(s => s.id), ["absent"]);
  assert.equal((await f.read(configured, 900))?.view.noShows, null);
  assert.doesNotMatch(JSON.stringify(current?.view), /ailg|403555|@example|abcdefgh/i);
});

test("missing checkout, disabled switches, changed checkout, expired window or no confirmation never claim", async () => {
  const f = fixture();
  const key = (await f.read())!.view.keys!.booking;
  for (const name of ["live_sends_enabled", "RECALL_API_KEY"]) {
    await f.press(key, { ...paused, [name]: "" });
  }
  for (const value of [undefined, "http://example.invalid", "https://join.bookmoreshowings.com/book/ailg-live"]) {
    const env = { ...paused, KAI_CHECKOUT_URL: value };
    assert.equal((await f.read(env))?.view.disabled.booking, "checkout page not set");
    assert.equal(await f.press(key, env), "checkout page not set");
  }
  await f.press(key, { ...paused, KAI_CHECKOUT_URL: checkout + "2" });
  await f.press(key, configured);
  await f.press(null);
  for (const second of [-1801, 10801]) await f.press(key, paused, "booking", second);
  assert.ok(!f.calls.includes("kai_claim_live_send"));
  assert.equal(f.chats.length + f.tags.length + f.jobs.length, 0);
});

test("paused pitch posts the displayed URL once through Kaitlyn without any individual sends", async () => {
  const f = fixture();
  const pitch = controlPitch("kai-live", paused);
  assert.equal(pitch.link, checkout);
  assert.equal(pitch.label, "Send checkout link");
  const keys = (await f.read())!.view.keys!;
  await f.press(keys.rejoin, paused, "rejoin");
  assert.equal(await f.press(keys.booking), "Posted in Zoom chat.");
  assert.deepEqual(f.chats, ["Here’s the Katherine AI checkout link: " + checkout]);
  assert.equal(f.calls.filter(c => c === "kai_claim_live_send").length, 1);
  assert.equal(f.jobs.length + f.tags.length, 0);
  assert.ok(!f.calls.includes("live_control_results"));
  await f.press(null, { ...paused, live_sends_enabled: "0" }, "remove");
  assert.equal(f.chats.at(-1), "removed");
});

test("provisioned pitch and no-show use separate Katherine triggers and require final checks", async () => {
  const f = fixture();
  const keys = (await f.read(configured))!.view.keys!;
  await f.press(keys.booking, configured);
  await f.press(keys.rejoin, configured, "rejoin");
  for (const job of f.jobs) await job();
  assert.deepEqual(f.tags, ["kail_pitch/present", "kail_resend_join/absent"]);
  assert.equal(f.calls.filter(c => c === "live_send_allowed").length, 2);
  assert.deepEqual(f.chats, ["Here’s the Katherine AI checkout link: " + checkout]);
  assert.equal(trigger("rejoin", { ...configured, KAI_JOIN_FIELD_ID: "89" }, "kai-live"), null);
  assert.equal(trigger("booking", { ...configured, KAI_PITCH_TAG: "ailg-l_pitch" }, "kai-live"), null);
  const paths: string[] = [];
  await assert.rejects(tagSender("booking", configured, async path => {
    paths.push(path);
    return { body: null, status: 404 };
  }, undefined, "kai-live"), /Missing live trigger/);
  assert.deepEqual(paths, ["/tags?search=kail_pitch"]);
});

test("Katherine rejoin verifies the personal URL in the configured field only", async () => {
  const seat = { id: "a", email: "a@example.invalid", phone: "+14035550101", token: "abcdefghjkmn" };
  const writes: unknown[] = [];
  let field = "89";
  const api = async <T>(path: string, init?: RequestInit) => {
    const replies: Record<string, unknown> = {
      "/tags?search=kail_resend_join": { tags: [{ id: "7", tag: "kail_resend_join" }] },
      "/contacts?email=a%40example.invalid": { contacts: [{ ...seat, id: "1" }] },
      "/contacts/1/fieldValues?limit=100": { fieldValues: [{ field, value: "https://join.bookmoreshowings.com/" + seat.token }] },
      "/contactTags": { contactTag: { id: "12" } },
    };
    assert.ok(Object.hasOwn(replies, path));
    if (path === "/contactTags") writes.push(JSON.parse(String(init?.body)));
    return { body: replies[path] as T, status: 200 };
  };
  const send = await tagSender("rejoin", configured, api, undefined, "kai-live");
  assert.equal(await send(seat, async () => true), "skipped");
  field = "101";
  assert.equal(await send(seat, async () => false), "skipped");
  assert.equal(await send(seat, async () => true), "tagged");
  assert.deepEqual(writes, [{ contactTag: { contact: "1", tag: "7" } }]);
});

test("Katherine's existing checkout becomes the same /buy link in the display, confirmation and Zoom post", async () => {
  const env = { ...paused, KAI_CHECKOUT_URL: "https://thefuturerealestateagent.com/katherine/checkout?utm_content=chat" };
  const buy = "https://thefuturerealestateagent.com/katherine/buy?utm_content=chat";
  assert.equal(controlPitch("kai-live", env).link, buy);
  const f = fixture();
  const key = (await f.read(env))!.view.keys!.booking;
  assert.equal(await f.press(key, { ...env, KAI_CHECKOUT_URL: buy }), "Posted in Zoom chat.");
  assert.deepEqual(f.chats, ["Here’s the Katherine AI checkout link: " + buy]);
  assert.deepEqual(f.tags, []);
});
