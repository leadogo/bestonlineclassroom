import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { parseDecision } from "./kaitlyn.ts";
import { recallChat } from "./recall-chat.ts";

const secret = Buffer.alloc(32, 42);
const env = { RECALL_API_KEY: "fixture",
  RECALL_WEBHOOK_SECRET: "whsec_" + secret.toString("base64"), KAITLYN_ZOOM_DESK_TS: "111.222" };
const bot = "11111111-2222-3333-4444-555555555555";
const replay = { key: "replay", question: "Is there a replay?", handling: "answer",
  approved: "Yes, registrants get it by email tomorrow morning.", approved_at: "2026-12-01" };
const chat = (text: string) => ({ event: "participant_events.chat_message", data: { bot: { id: bot }, data: {
  id: "event-1", participant: { id: 75, name: "Ana Jones", is_host: false }, data: { text, to: "everyone" },
} } });
function signed(payload: unknown, id = "delivery", timestamp = Math.floor(Date.now()/1000), signature?: string) {
  const body = JSON.stringify(payload);
  const mac = createHmac("sha256", secret).update(id + "." + timestamp + "." + body).digest("base64");
  return new Request("https://example.invalid/api/webhooks/recall", { method: "POST", body, headers: {
    "webhook-id": id, "webhook-timestamp": String(timestamp), "webhook-signature": signature ?? "v1,old v1," + mac,
  } });
}

function fixture(vip = false) {
  const state = { room: "ailg-l" as string | null, allow: true, slack: true, retryDesk: false, rows: [replay] as unknown[], calls: 0,
    sent: [] as string[], notices: [] as unknown[], claimed: new Set<string>(), prompts: [] as string[],
    decision: parseDecision({ action: "ask_william" }), logged: [] as string[] };
  const store = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (input, init) => {
    const { pathname, searchParams: q } = new URL(String(input));
    const body = init?.body && JSON.parse(String(init.body));
    state.calls++;
    if (pathname.endsWith(vip ? "/vip_claim_kaitlyn_message" : "/claim_kaitlyn_message")) {
      assert.equal(body.p_bot, bot);
      if (state.claimed.has(body.p_message)) {
        const retry = state.retryDesk;
        state.retryDesk = false;
        return Response.json(retry ? "desk:" + state.room : null);
      }
      state.claimed.add(body.p_message);
      return Response.json(state.room);
    }
    if (pathname.endsWith("/kaitlyn_zoom_messages") && init?.method === "PATCH") {
      assert.equal(q.get("reserved_at"), "is.null");
      assert.equal(q.get("message_id"), "eq.delivery");
      assert.deepEqual(body, { desk_retry: true });
      state.retryDesk = true;
      return Response.json([]);
    }
    if (pathname.endsWith("/kaitlyn_kb")) {
      assert.equal(q.get("handling"), "eq.answer");
      assert.equal(q.get("approved_at"), "not.is.null");
      assert.equal(q.get("event.slug"), "eq.ailg-r");
      assert.doesNotMatch(q.get("select")!, /\banswer\b/);
      return Response.json(Number(q.get("offset")) ? [] : state.rows);
    }
    if (pathname.endsWith(vip ? "/vip_reserve_kaitlyn_reply" : "/reserve_kaitlyn_reply")) return Response.json(state.allow);
    assert.ok(pathname.endsWith(vip ? "/vip_zoom_posts" : "/kaitlyn_zoom_posts"));
    if (body.posted_at) state.logged.push(q.get("key")!);
    return Response.json([]);
  } } });
  const run = (req: Request, flags = env) => recallChat(req, flags, () => store, async (url, init) => {
    assert.equal(String(url), "https://us-west-2.recall.ai/api/v1/bot/" + bot + "/send_chat_message/");
    const payload = JSON.parse(String(init?.body));
    assert.equal(payload.to, "everyone");
    state.sent.push(payload.message);
    return Response.json({});
  }, async (_, notice, opts) => {
    state.notices.push({ notice, opts });
    return { ok: state.slack };
  }, async system => {
    state.prompts.push(system);
    return { decision: state.decision, ms: 1 };
  });
  return { state, run };
}

test("missing verification secret, invalid, unsigned, expired and oversized never reach storage", async () => {
  const { run, state } = fixture(), payload = chat("Price?");
  assert.equal((await run(signed(payload), { ...env, RECALL_WEBHOOK_SECRET: "" })).status, 503);
  for (const signature of ["", "v1,broken", "v1," + secret.toString("base64")]) {
    assert.equal((await run(signed(payload, "msg", undefined, signature))).status, 401);
  }
  assert.equal((await run(signed(payload, "msg", 1700000000))).status, 401);
  assert.equal((await run(signed(chat("x".repeat(65536))))).status, 413);
  assert.equal(state.calls, 0);
});

test("ignore own, team, host, private, moderated and irrelevant deliveries", async () => {
  const { run, state } = fixture();
  for (const name of ["Kaitlyn", "William Kabrall", "Sagar", "Jeremy", "Book More Showings", "Kevin", "Akash"]) {
    const msg = chat("Price?");
    msg.data.data.participant.name = name;
    await run(signed(msg));
  }
  const host = chat("Price?"), privateChat = chat("Price?");
  host.data.data.participant.is_host = true;
  privateChat.data.data.data.to = "only_bot";
  for (const value of [host, privateChat, chat("https://example.com"), chat("scam"), chat("@Ana, cost?"), {}]) {
    assert.equal((await run(signed(value))).status, 204);
  }
  assert.equal(state.calls, 0);
});

test("replay id is unique across deliveries, public answer and acknowledged log only once", async () => {
  const { run, state } = fixture(), event = chat(replay.question);
  await Promise.all([run(signed(event)), run(signed(event, "retry"))]);
  assert.deepEqual(state.sent, [replay.approved]);
  assert.deepEqual(state.logged, ["eq.reply:event-1"]);
  assert.deepEqual(state.notices, []);
});

test("only an approved key can supply words, the classifier cannot invent or quote a staged answer", async () => {
  const { run, state } = fixture();
  state.rows.push({ ...replay, key: "pending", approved_at: null, approved: "Draft" },
    { ...replay, key: "ignored", handling: "ignore", approved: "Ignored" });
  state.decision = parseDecision({ action: "reply", sure: true, text: "invented", kb: { key: "replay" } });
  await run(signed(chat("Do we get to rewatch?")));
  assert.deepEqual(state.sent, [replay.approved]);
  assert.doesNotMatch(state.prompts[0], /Draft|Ignored/);
});

test("price and discounts always use the exact number-free line, including recorded-room exceptions", async () => {
  for (const text of ["How much is Katherine?", "Does it cost $249?", "Discount?", "Is this free?", "What do you charge?", "CAD 997?"]) {
    const { run, state } = fixture();
    await run(signed(chat(text)));
    assert.deepEqual(state.sent, ["William covers that live in a few minutes"]);
    assert.deepEqual(state.prompts, []);
  }
});

test("unknown and unsafe answers go only to the Slack thread with escaped question and first name", async () => {
  for (const row of [replay, ...["$249 a month", "half off today", "guaranteed", "great question", "https://evil.invalid", "12"].map(
    approved => ({ ...replay, approved, question: "Will <!channel> see this?" }))]) {
    const { run, state } = fixture();
    state.rows = [row];
    await run(signed(chat("Will <!channel> see this?")));
    assert.deepEqual(state.sent, []);
    assert.equal(state.notices.length, 1);
    assert.match(JSON.stringify(state.notices), /Ana asked.*&lt;!channel&gt;.*111\.222/);
    assert.doesNotMatch(JSON.stringify(state.notices), /Jones/);
  }
});

test("a removed or unmatched bot and a denied reply slot cannot post", async () => {
  for (const room of ["challenge", "kai-live", null]) {
    const { run, state } = fixture();
    state.room = room;
    state.allow = false;
    await run(signed(chat("price?")));
    assert.equal(state.calls, room ? 2 : 1);
    assert.deepEqual(state.sent, []);
  }
});

test("Slack retries retain the intake slot and do not classify the same question again", async () => {
  const { run, state } = fixture();
  const item = chat("Will you integrate my custom tool?");
  Reflect.deleteProperty(item.data.data, "id");
  state.slack = false;
  assert.equal((await run(signed(item))).status, 503);
  assert.equal(state.claimed.size, 1);
  state.slack = true;
  assert.equal((await run(signed(item))).status, 204);
  await run(signed(item));
  assert.ok(state.claimed.has("delivery"));
  assert.equal(state.notices.length, 2);
  assert.equal(state.prompts.length, 1);
  assert.deepEqual(state.notices[0], state.notices[1]);
  assert.deepEqual(state.sent, []);
});

test("both postNotice payload shapes escape broadcast tokens and omit link_names", async () => {
  for (const padding of ["", "word ".repeat(76)]) {
    const { run, state } = fixture();
    await run(signed(chat(padding + "Can <!here> and <!channel> help @everyone?")));
    assert.equal(state.notices.length, 1);
    const payload = JSON.stringify(state.notices[0]);
    assert.match(payload, padding ? /"detail"/ : /"note"/);
    assert.match(payload, /&lt;!here&gt; and &lt;!channel&gt;/);
    assert.doesNotMatch(payload, /<!|"link_names":/);
  }
});

test("format characters embedded in price and discount questions cannot bypass the fixed reply", async () => {
  for (const question of ["ＰＲ\u200bＩＣＥ?", "di\u2060sco\u00adunt?", "co\ufeffst?", "pr\u034fic\u20dde?", "pr\u115fi\u1160ce?", "di\u3164sco\uffa0unt?"]) {
    const { run, state } = fixture();
    await run(signed(chat(question)));
    assert.deepEqual(state.sent, ["William covers that live in a few minutes"]);
    assert.deepEqual(state.prompts, []);
  }
});

test("individual combining marks and Hangul fillers cannot hide prices in questions or approved answers", async () => {
  for (const hidden of ["\u034f", "\u20dd", "\u115f", "\u1160", "\u3164", "\uffa0"]) {
    const price = "pr" + hidden + "ice";
    const incoming = fixture();
    await incoming.run(signed(chat("What is the " + price + "?")));
    assert.deepEqual(incoming.state.sent, ["William covers that live in a few minutes"]);
    assert.deepEqual(incoming.state.prompts, []);

    const outgoing = fixture();
    outgoing.state.rows = [{ ...replay, approved: "Ask about the " + price + " today." }];
    await outgoing.run(signed(chat(replay.question)));
    assert.deepEqual(outgoing.state.sent, []);
    assert.equal(outgoing.state.notices.length, 1);
  }
});

test("VIP chat uses isolated claims, reservations and post receipts", async () => {
  const { state, run } = fixture(true);
  state.room = "challenge-vip";
  const req = signed(chat("Price?"));
  await run(new Request(req.url + "?vip=1", { method: "POST", headers: req.headers, body: await req.text() }));
  assert.deepEqual(state.logged, ["eq.reply:event-1"]);
  assert.equal(state.sent.length, 1);
});
