import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CATEGORIES, guard, parseDecision, postsItself, replyKind, SHAPES, systemPrompt, userTurn } from "./kaitlyn.ts";

const facts = readFileSync(new URL("../../docs/kaitlyn-kai-r-facts.md", import.meta.url), "utf8");
const encore = { slug: "kai-r", kaitlyn_facts: facts };
const price = { action: "reply", category: "price", sure: true, text: "$1,497 covers 6 months" };
const turn = { name: "Alex", body: "How much?", minute: 1, pitchMinute: 61, priorOwn: [], modReplies: [], said: [], recent: [], market: null, katherine: false };

test("only kai-r offers checkout and plain prices throughout the class", () => {
  const prompt = systemPrompt(encore);
  assert.ok(prompt.includes(facts.trim()));
  assert.match(prompt, /answer plainly from FACTS at any minute/);
  assert.match(prompt, /category checkout/);
  assert.doesNotMatch(prompt, /Never a BMS price|\$10 a day|BEFORE THE PITCH \(ROOM|pricing comes up at the end|book a call/i);
  assert.match(prompt, /never a date, the weather or the news/);
  assert.match(prompt, /the illusion tested or exposed/);
  for (const minute of [1, 80]) {
    const room = userTurn({ ...turn, minute }, encore.slug);
    assert.match(room, /checkout is open/);
    assert.doesNotMatch(room, /booking is open|before the pitch/);
  }
  for (const slug of ["ailg-r", "test-run", "kai-live", ""]) {
    const event = { ...encore, slug };
    assert.equal(systemPrompt(event), systemPrompt(facts));
    assert.match(systemPrompt(event), /Never a BMS price.*\$249.*\$10 a day/);
    assert.match(userTurn(turn, slug), /before the pitch/);
    assert.equal(guard(price.text, false, event), "a price");
    assert.equal(guard("18¢ per minute", false, event), "a price");
    assert.equal(parseDecision(price, { event }).action, "ask_william");
    assert.equal(parseDecision(price, { event, beforePitch: true, pick: 0 }).text, SHAPES.later[0]);
  }
});

test("kai-r checks full money tokens against this event's facts, including extras and mixed replies", () => {
  for (const beforePitch of [true, false]) {
    for (const text of [price.text, "$249/mo after 6 months", "18¢ a minute, 54¢ for 3 minutes, about $54 for 100 of those",
      "caller ID is 12¢ per answered call", "$25/month after 5 seats, $2.50/month per extra number", "Splitit where available at checkout",
      "book a setup call after checkout", "no money-back guarantee, support for all 6 months"]) {
      assert.equal(guard(text, beforePitch, encore), null, text);
      const d = parseDecision({ ...price, text }, { event: encore, beforePitch });
      assert.equal(d.text, text);
      assert.equal(postsItself("assisted", d), true, text);
    }
    for (const text of ["$997", "$1,497 plus $997", "$2499", "$2.501", "$10 a day", "$18", "118¢", "19¢", "997/mo", "997 dollars",
      "book a call to get started", "a free consult", "we guarantee results", "it's recorded", "this is live", "on Jan 12", "I'm a bot"]) {
      assert.ok(guard(text, beforePitch, encore), text);
      assert.equal(parseDecision({ ...price, text }, { event: encore, beforePitch }).action, "ask_william", text);
    }
  }
  assert.equal(guard(price.text, false, { ...encore, kaitlyn_facts: null }), "a price");
  assert.equal(guard("$79", false, { ...encore, kaitlyn_facts: "$79" }), null);
  assert.equal(guard("$79", false, encore), "a price");
  assert.equal(parseDecision({ ...price, action: "ghost", text: "$997" }, { event: encore }).text, "");
  assert.equal(parseDecision({ ...price, action: "ghost" }, { event: encore, beforePitch: true }).action, "skip");
  assert.equal(parseDecision({ ...price, sure: false }, { event: encore, beforePitch: true }).action, "ask_william");
});

test("each encore price must match its own billing unit, even in mixed replies", () => {
  for (const text of [
    "$1,497 a month", "it's $1,497 for a year", "$249 for 6 months", "$249 one time",
    "12¢ a minute", "18¢ per call", "$2.50 per minute",
    "$1,497/mo", "$1,497 per minute", "$1,497 a call", "$1,497 annually",
    "$249", "18¢", "12¢", "$25", "$2.50", "$25 per call", "$249/mo plus $25 a year",
    "18¢ a minute and 12¢ a minute", "$54/mo", "54¢ per minute",
  ]) {
    assert.equal(guard(text, false, encore), "a price", text);
    assert.equal(parseDecision({ ...price, text }, { event: encore, beforePitch: true }).action, "ask_william", text);
    assert.equal(parseDecision({ ...price, text, action: "ghost" }, { event: encore }).text, "", text);
  }
  for (const text of [
    "$1,497", "$1,497 for 6 months, then $249 a month", "$249 per month", "$249 monthly",
    "18¢ for each minute", "18¢/min", "18¢ per minute", "12¢ a call", "12¢ per answered call",
    "$25/mo per extra teammate and $2.50 per month for another number",
  ]) assert.equal(guard(text, true, encore), null, text);
});

test("encore rejects sales calls at any minute but allows setup and onboarding", () => {
  for (const text of ["hop on a quick call with the team", "book a spot", "a setup call and a free consult"]) {
    for (const early of [true, false]) assert.equal(guard(text, early, encore), "a sales call", text);
  }
  for (const text of ["book a setup call after checkout", "your onboarding call with the team", "she calls your leads"]) {
    assert.equal(guard(text, true, encore), null, text);
  }
});

test("all non-market categories check figures, except the outline minute itself", () => {
  const result = (text: string, category: string) => parseDecision({ ...price, text, category }, { event: encore }).action;
  for (const category of [...CATEGORIES, "checkout"]) {
    if (category !== "market") assert.equal(result("35 languages", category), "ask_william", category);
  }
  assert.equal(result("he covers that around minute 35", "other"), "reply");
  assert.equal(result("he covers 35 languages around minute 35", "other"), "ask_william");
  assert.equal(result("it's 997", "price"), "ask_william");
  assert.equal(result("she speaks 31 languages", "product"), "ask_william");
  assert.equal(result("over 1,500 appointments for more than 360 agents", "product"), "reply");
  assert.equal(result("2 to 3 appointments per 100 Facebook leads", "product"), "reply");
  assert.equal(result("9 in Boston", "market"), "reply");
});

test("checkout uses a per-viewer CTA in auto, assisted, delayed and desk replies", () => {
  const input = { ...price, category: "checkout", text: "tap Get Katherine AI below" };
  const d = parseDecision(input, { event: encore, beforePitch: true });
  assert.equal(postsItself("auto", d), true);
  assert.equal(postsItself("assisted", d), true);
  assert.equal(postsItself("shadow", d), false);
  for (const kind of ["kaitlyn", "autopilot", "text"] as const) {
    assert.equal(replyKind(d.category, kind), "cta");
    assert.equal(replyKind(parseDecision(input).category, kind), kind);
    assert.equal(replyKind(price.category, kind), kind);
  }
  assert.equal(parseDecision({ ...input, text: "https://example.com" }, { event: encore }).action, "ask_william");
});
