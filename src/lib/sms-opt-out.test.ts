import { test } from "node:test";
import assert from "node:assert/strict";
import { pushToRoezan, roezanPushEnabled, roezanExportRows, acTagEnabled, authorize, classify, flagLookup, last4, mergeReport, parseReport, tagOptOut, toE164, type OptOutReport } from "./sms-opt-out.ts";

test("authorize: Bearer for Katherine, x-optout-secret for Zapier, 503 while Zapier's secret is unset", () => {
  assert.equal(authorize("Bearer k1", null, "k1", "z1"), "katherine");
  assert.equal(authorize("Bearer k2", null, "k1", "z1"), 401);
  assert.equal(authorize("Bearer ", null, "", "z1"), 401, "an unset Bearer secret refuses everything");
  assert.equal(authorize("Bearer k1", "z1", "k1x", "z1"), 401, "a wrong Bearer is not rescued by a right Zapier secret");
  assert.equal(authorize(null, "z1", "k1", "z1"), "zapier");
  assert.equal(authorize(null, "z2", "k1", "z1"), 401);
  assert.equal(authorize(null, "z1", "k1", ""), 503, "fail closed");
  assert.equal(authorize(null, "", "k1", ""), 503);
  assert.equal(authorize(null, null, "k1", "z1"), 401, "no auth at all");
});

test("toE164: US/Canada numbers only", () => {
  assert.equal(toE164("+1 (415) 555-2671"), "+14155552671");
  assert.equal(toE164("4155552671"), "+14155552671");
  assert.equal(toE164("14155552671"), "+14155552671");
  assert.equal(toE164(4155552671), "+14155552671");
  assert.equal(toE164("+44 20 7946 0958"), null, "another country");
  assert.equal(toE164("+14155552"), null, "too short");
  assert.equal(toE164("1155552671"), null, "area code cannot start with 1");
  assert.equal(toE164("4151552671"), null, "exchange cannot start with 1");
  assert.equal(toE164(""), null);
  assert.equal(toE164(null), null);
  assert.equal(last4("+14155552671"), "…2671");
});

test("classify: the whole message must be a carrier keyword or a listed soft phrase", () => {
  for (const m of ["STOP", "stop", " Stop. ", "STOP!", "STOPALL", "stop all", "UNSUBSCRIBE", "Cancel", "END", "quit", "REVOKE", "OPTOUT", "opt out", "OPT-OUT"]) assert.equal(classify(m), "stop", m);
  for (const m of ["No thanks", "no thanks!", "Not interested.", "remove me", "Take me off", "don't text me", "Dont text me", "Stop texting me", "WRONG NUMBER", "emails only"]) assert.equal(classify(m), "soft", m);
  for (const m of ["stop by my office", "Can't stop thinking about it", "when does it end?", "I'll cancel my 3pm", "yes", "", "thanks", "no"]) assert.equal(classify(m), null, m);
  assert.equal(classify(undefined), null);
});

test("parseReport: phone and source checked, ordinary replies ignored, message never stored", () => {
  const r = parseReport({ phone: "(415) 555-2671", source: "Roezan", message: "Stop" }, false) as OptOutReport;
  assert.equal(r.phone, "+14155552671");
  assert.equal(r.source, "roezan");
  assert.equal(r.reason, "stop");
  assert.equal(r.keyword, "STOP");
  const soft = parseReport({ phone: "4155552671", source: "roezan", message: "no thanks" }, false) as OptOutReport;
  assert.equal(soft.reason, "soft");
  assert.equal(soft.keyword, null, "free text is never stored");
  assert.ok(!JSON.stringify(soft).includes("thanks"));
  assert.deepEqual(parseReport({ phone: "4155552671", source: "roezan", message: "what time is it?" }, false), { ignored: true });
  assert.ok("error" in parseReport({ phone: "+442079460958", source: "roezan", message: "STOP" }, false));
  assert.ok("error" in parseReport({ phone: "4155552671", source: "twilio", message: "STOP" }, false));
  assert.equal((parseReport({ phone: "4155552671", source: "ghl", keyword: "STOP" }, true) as OptOutReport).reason, "stop", "keyword alone works");
  const both = parseReport({ phone: "4155552671", source: "roezan", message: "Stop please", keyword: "STOP" }, false) as OptOutReport;
  assert.equal(both.reason, "stop", "an unmatched message never hides a matched keyword");
  assert.equal(both.keyword, "STOP");
});

test("parseReport: a Katherine (Bearer) report with no text is a DND; a Zapier one is not", () => {
  assert.equal((parseReport({ phone: "4155552671", source: "ghl" }, true) as OptOutReport).reason, "dnd");
  assert.equal((parseReport({ phone: "4155552671", source: "ghl", keyword: "DND" }, true) as OptOutReport).reason, "dnd", "a non-carrier keyword from Katherine is a DND");
  assert.deepEqual(parseReport({ phone: "4155552671", source: "roezan" }, false), { ignored: true });
});

test("parseReport: `at` is used when sane, else now", () => {
  const at = "2026-12-13T20:00:00.000Z";
  assert.equal((parseReport({ phone: "4155552671", source: "roezan", message: "STOP", at }, false) as OptOutReport).at, at);
  const future = (parseReport({ phone: "4155552671", source: "roezan", message: "STOP", at: "2099-01-01T00:00:00Z" }, false) as OptOutReport).at;
  assert.ok(Date.parse(future) <= Date.now() + 1000, "a future time is replaced by now");
  const junk = (parseReport({ phone: "4155552671", source: "roezan", message: "STOP", at: "soon" }, false) as OptOutReport).at;
  assert.ok(Number.isFinite(Date.parse(junk)));
});

test("mergeReport: idempotent repeats; a stronger reason wins; a report after a clear re-opts out", () => {
  const now = "2026-12-14T05:00:00.000Z";
  const stop: OptOutReport = { phone: "+14155552671", source: "roezan", reason: "stop", keyword: "STOP", at: now };
  const soft: OptOutReport = { ...stop, source: "katherine", reason: "soft", keyword: null };
  assert.deepEqual(mergeReport({ reason: "stop", cleared_at: null }, stop, now), { reason: "stop", source: "roezan", keyword: "STOP", last_seen_at: now, cleared_at: null }, "the same STOP twice");
  assert.deepEqual(mergeReport({ reason: "stop", cleared_at: null }, soft, now), { reason: "stop", last_seen_at: now, cleared_at: null }, "a soft reply never weakens a STOP");
  assert.equal(mergeReport({ reason: "soft", cleared_at: null }, stop, now).reason, "stop");
  assert.equal(mergeReport({ reason: "dnd", cleared_at: null }, soft, now).reason, "dnd");
  assert.deepEqual(mergeReport({ reason: "stop", cleared_at: "2026-12-14T01:00:00Z" }, soft, now), { reason: "soft", source: "katherine", keyword: null, last_seen_at: now, cleared_at: null });
});

test("flagLookup: the feed flag matches any spelling of the phone; an unreadable list leaves the field out", () => {
  const flag = flagLookup(new Set(["+14155552671"]));
  assert.equal(flag("+14155552671"), true);
  assert.equal(flag("415-555-2671"), true);
  assert.equal(flag("+14155550000"), false);
  assert.equal(flag(null), false);
  assert.equal(flagLookup(null)("+14155552671"), undefined);
});

test("tagOptOut: switch OFF = no AC call; ON tags by email first, else by phone", async () => {
  const calls: string[] = [];
  const ac = {
    byEmail: async (e: string) => (calls.push(`email:${e}`), e === "ana@x.com" ? "c1" : null),
    byPhone: async (p: string) => (calls.push(`phone:${p}`), "c9"),
    tag: async (id: string) => (calls.push(`tag:${id}`), true),
  };
  assert.equal(await tagOptOut("+14155552671", ["ana@x.com"], false, ac), false);
  assert.deepEqual(calls, [], "OFF makes no AC call at all");
  assert.equal(await tagOptOut("+14155552671", ["ana@x.com", "bo@x.com"], true, ac), true);
  assert.deepEqual(calls, ["email:ana@x.com", "email:bo@x.com", "tag:c1"]);
  calls.length = 0;
  assert.equal(await tagOptOut("+14155552671", [], true, ac), true);
  assert.deepEqual(calls, ["phone:+14155552671", "tag:c9"]);
  assert.equal(acTagEnabled(undefined), false, "default OFF");
  assert.equal(acTagEnabled(""), false);
  assert.equal(acTagEnabled("1"), true);
});

test("roezanExportRows: phones kept, names and emails dropped, earliest date wins, bad phones counted", () => {
  const csv = [
    "First Name,Last Name,Email,Phone,Opted In,Opt In Method,Created At,Opted Out At",
    "Ana,Lee,ana@x.com,14155552671,Yes,Form,2026-01-02 10:00:00,2026-03-14 19:04:07",
    "Ana,Lee,ana2@x.com,+1 415 555 2671,Yes,Form,2026-01-01 10:00:00,",
    "Bo,Ray,bo@x.com,2125550123,Yes,Form,2026-02-01 08:00:00,",
    "Cy,Oh,cy@x.com,123,Yes,Form,2026-02-01 08:00:00,",
    "",
  ].join("\n");
  const r = roezanExportRows(csv);
  assert.equal(r.badPhone, 1);
  assert.equal(r.duplicates, 1);
  assert.deepEqual(r.rows, [
    { phone_e164: "+14155552671", source: "roezan", reason: "stop", first_seen_at: "2026-01-01T10:00:00.000Z" },
    { phone_e164: "+12125550123", source: "roezan", reason: "stop", first_seen_at: "2026-02-01T08:00:00.000Z" },
  ]);
  assert.ok(!JSON.stringify(r).includes("@"), "no emails");
  assert.throws(() => roezanExportRows("Name,Email\nA,a@x.com"));
});

test("parseReport: Roezan's Zapier 'Contact Opted Out' trigger (event=opted_out) is a STOP without any text", () => {
  for (const event of ["opted_out", "Opted Out", "opted-out"]) assert.equal((parseReport({ phone: "4155552671", source: "roezan", event }, false) as OptOutReport).reason, "stop", event);
  assert.equal((parseReport({ phone: "4155552671", source: "roezan", event: "opted_out" }, false) as OptOutReport).keyword, null);
  assert.deepEqual(parseReport({ phone: "4155552671", source: "roezan", event: "message_received" }, false), { ignored: true });
});

test("pushToRoezan: switch OFF, no URL, or a Roezan row = no call; else one POST with phone, source, reason", async () => {
  const posts: Array<[string, string]> = [];
  const post = async (u: string, b: string) => (posts.push([u, b]), true);
  const row = { phone_e164: "+14155552671", source: "katherine", reason: "stop" as const };
  assert.equal(await pushToRoezan(row, false, "https://hooks.zapier.test/x", post), false);
  assert.equal(await pushToRoezan(row, true, "", post), false);
  assert.equal(await pushToRoezan({ ...row, source: "roezan" }, true, "https://hooks.zapier.test/x", post), false, "never back to where it came from");
  assert.deepEqual(posts, []);
  assert.equal(await pushToRoezan(row, true, "https://hooks.zapier.test/x", post), true);
  assert.deepEqual(posts, [["https://hooks.zapier.test/x", JSON.stringify({ phone: "+14155552671", source: "katherine", reason: "stop" })]]);
  assert.equal(roezanPushEnabled(undefined), false, "default OFF");
  assert.equal(roezanPushEnabled("1"), true);
});
