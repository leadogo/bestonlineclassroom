import assert from "node:assert/strict";
import test from "node:test";
import { GET, POST } from "../app/api/cron/client-tags/route.ts";
import { contactIdByPhone } from "./activecampaign.ts";
import { syncClientTags } from "./client-tags.ts";
import { INTEL_CHANNEL, noticeIssues, renderNotice, type Notice } from "./slack.ts";

const env = {
  CRON_SECRET: "fixture", MONDAY_API_TOKEN: "fixture",
  ACTIVECAMPAIGN_API_URL: "https://ac.invalid/", ACTIVECAMPAIGN_API_KEY: "fixture",
  BMS_OPS_URL: "https://bridge.invalid", LARRY_BRIDGE_SECRET: "fixture",
};
Object.assign(process.env, env);

function row(name: string, text: string, phone = "", checked = false) {
  return { name, phones: phone ? [{ text: phone }] : [], column_values: [
    { id: "email_mm9wgm9m", text }, { id: "boolean_mma1xtyx", checked },
  ] };
}

function fixture() {
  const phone = "+1 202 555 0101";
  const first = [
    row("Checked", "checked@example.org", "", true), row("TeSt buyer", "sample@example.org"),
    row("Churned", "  BUYER@example.org ", "+12025550102"), row("Fix <@here>", ""),
    row("Invalid", "bad email"), row("Try phone", "old@example.org"),
  ];
  const next = [row("Not found", "missing@example.org"), row("Already", "known@example.org")];
  const old = [
    { name: "Duplicate", phones: [], column_values: [{ id: "text", text: "buyer@example.org" }] },
    { name: "Has phone", phones: [{ text: phone }], column_values: [{ id: "text", text: "OLD@example.org" }] },
  ];
  const kai = [{ name: "Mirror", phones: [], column_values: [
    { id: "lookup_mm9xzf82", text: null, display_value: "  Buyer@Example.org " },
  ] }];
  const calls: { url: URL; method: string; time: number }[] = [];
  const writes: { contact: string; tag: string }[] = [];
  const notices: { channel: string; notice: Notice }[] = [];
  const send: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = init?.method ?? "GET";
    calls.push({ url, method, time: Date.now() });
    const params = url.searchParams;
    if (url.host === "api.monday.com") {
      assert.equal(url.href, "https://api.monday.com/v2");
      assert.equal(method, "POST");
      assert.equal(new Headers(init?.headers).get("API-Version"), "2024-10");
      const { query, variables } = JSON.parse(String(init?.body));
      assert.match(query, /^query /);
      assert.match(query, /column_values\(types: \[phone\]\)/);
      if (query.includes("next_items_page")) {
        assert.equal(variables.cursor, "more+/=");
        return Response.json({ data: { next_items_page: { items: next, cursor: null } } });
      }
      const items = query.includes("18443509224") ? first : query.includes("3911515653") ? old : kai;
      if (items === kai) {
        assert.match(query, /18443514289/);
        assert.match(query, /\.\.\. on MirrorValue \{ display_value \}/);
      }
      const items_page = { items, cursor: items === first ? "more+/=" : null };
      return Response.json({ data: { boards: [{ items_page }] } });
    }
    if (url.host === "bridge.invalid" && url.pathname === "/api/internal/persona-post" && method === "POST") {
      notices.push(JSON.parse(String(init?.body)));
      return Response.json({ ok: true });
    }
    assert.equal(url.host, "ac.invalid");
    if (url.pathname === "/api/3/contacts" && method === "GET") {
      if (params.has("tagid")) return Response.json({ contacts: params.get("tagid") === "505"
        ? [{ id: "3", email: "known@example.org" }] : [] });
      if (params.has("search")) {
        assert.equal(params.get("search"), phone);
        return Response.json({ contacts: [{ id: "2", phone: "1 (202) 555-0101" }] });
      }
      const email = params.get("email");
      return Response.json({ contacts: email === "buyer@example.org" ? [{ id: "1", email }] : [] });
    }
    assert.equal(url.pathname, "/api/3/contactTags");
    assert.equal(method, "POST");
    const { contactTag } = JSON.parse(String(init?.body));
    writes.push(contactTag);
    return contactTag.contact === "2" ? new Response(null, { status: 422 })
      : Response.json({ contactTag: { id: "77" } }, { status: 201 });
  };
  return { send, first, next, old, kai, calls, writes, notices };
}

const request = (query = "", method = "GET") => new Request("https://example.org/api/cron/client-tags" + query,
  { method, headers: { authorization: "Bearer fixture" } });

test("nightly sync pages all boards, skips tests, dedupes per tag, handles phone fallback, 422 and misses", async () => {
  const f = fixture();
  const result = await syncClientTags(env, f.send, false);
  assert.deepEqual(result, { ok: true, dry: false, noEmail: 2, counts: {
    client_bms: { seen: 4, tagged: 1, already: 2, notInAC: 1, wouldTag: 0 },
    kai_buyer: { seen: 1, tagged: 1, already: 0, notInAC: 0, wouldTag: 0 },
  } });
  assert.deepEqual(f.writes, [{ contact: "1", tag: "505" }, { contact: "2", tag: "505" }, { contact: "1", tag: "506" }]);
  const ac = f.calls.filter(c => c.url.host === "ac.invalid");
  assert.deepEqual(ac.flatMap(c => c.url.searchParams.getAll("email")), ["buyer@example.org", "old@example.org", "missing@example.org"]);
  const phone = ac.findIndex(c => c.url.searchParams.has("search"));
  assert.equal(ac[phone - 1].url.searchParams.get("email"), "old@example.org");
  assert.equal(ac.filter(c => c.url.searchParams.has("search")).length, 1);
  for (let i = 4; i < ac.length; i++) assert.ok(ac[i].time - ac[i - 4].time >= 1000);
  assert.equal(f.calls.some(c => c.method === "DELETE"), false);
  assert.equal(ac.some(c => c.method === "POST" && c.url.pathname !== "/api/3/contactTags"), false);
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].channel, INTEL_CHANNEL);
  assert.deepEqual(noticeIssues(f.notices[0].notice), []);
  const text = renderNotice(f.notices[0].notice);
  assert.match(text, /client_bms — 4 seen, 1 newly tagged, 2 already, 1 not in AC/);
  assert.match(text, /kai_buyer — 1 seen, 1 newly tagged, 0 already, 0 not in AC/);
  assert.match(text, /Fix &lt;@here&gt;, Invalid/);
  assert.doesNotMatch(text, /example.org/);
});

for (const method of ["GET", "POST"]) {
  test(`${method} dry=1 posts Monday queries without AC writes or Slack notices`, async t => {
    const f = fixture();
    t.mock.method(globalThis, "fetch", f.send);
    const response = method === "GET" ? await GET(request("?dry=1")) : await POST(request("?now=1&dry=1", "POST"));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true, dry: true, noEmail: 2, counts: {
      client_bms: { seen: 4, tagged: 0, already: 1, notInAC: 1, wouldTag: 2 },
      kai_buyer: { seen: 1, tagged: 0, already: 0, notInAC: 0, wouldTag: 1 },
    } });
    assert.ok(f.calls.every(c => c.url.host === "api.monday.com" || (c.url.host === "ac.invalid" && c.method === "GET")));
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.notices, []);
  });
}

test("invalid cron requests make no calls and a missing Monday token only alerts Slack", async t => {
  const f = fixture();
  t.mock.method(globalThis, "fetch", f.send);
  assert.equal((await GET(new Request(request().url))).status, 401);
  assert.equal((await GET(request("", "HEAD"))).status, 405);
  assert.equal((await GET(request("?dry=0"))).status, 400);
  assert.equal((await GET(request("?unexpected=1"))).status, 400);
  assert.equal((await POST(request("", "POST"))).status, 400);
  assert.equal(f.calls.length, 0);
  delete process.env.MONDAY_API_TOKEN;
  t.after(() => { process.env.MONDAY_API_TOKEN = env.MONDAY_API_TOKEN; });
  const response = await POST(request("?now=1", "POST"));
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { ok: false, reason: "monday_token_missing" });
  assert.deepEqual(f.calls.map(c => c.url.host), ["bridge.invalid"]);
  assertStopped(f.notices, "monday_token_missing");
});

test("quiet when unchanged, posts missing names alone", async () => {
  const f = fixture();
  for (const items of [f.first, f.old, f.kai]) items.length = 0;
  f.next.splice(0, 1);
  assert.equal((await syncClientTags(env, f.send, false)).ok, true);
  assert.equal(f.notices.length, 0);
  f.first.push(row("No address", ""));
  assert.equal((await syncClientTags(env, f.send, false)).ok, true);
  assert.equal(f.notices.length, 1);
  assert.match(renderNotice(f.notices[0].notice), /No address/);
  assert.deepEqual(f.writes, []);
});

function assertStopped(notices: { channel: string; notice: Notice }[], reason: string) {
  assert.equal(notices.length, 1);
  assert.equal(notices[0].channel, INTEL_CHANNEL);
  const { notice } = notices[0];
  assert.deepEqual(noticeIssues(notice), []);
  const text = renderNotice(notice);
  assert.match(text, /stopped early/);
  assert.ok(text.includes(reason));
}

test("early failures report the reason once, even before any rows, and dry failures stay quiet", async () => {
  for (const [config, reason] of [
    [{ ...env, ACTIVECAMPAIGN_API_KEY: "" }, "ac_config_missing"],
    [env, "monday_read_failed"],
  ] as const) {
    const f = fixture();
    const send: typeof fetch = async (input, init) => new URL(String(input)).host === "api.monday.com"
      ? Response.json({ errors: [{}], data: { boards: [] } }) : f.send(input, init);
    assert.equal((await syncClientTags(config, send, true)).reason, reason);
    assert.equal(f.calls.length, 0);
    assert.equal((await syncClientTags(config, send, false)).reason, reason);
    assert.deepEqual(f.calls.map(c => c.url.host), ["bridge.invalid"]);
    assertStopped(f.notices, reason);
  }
});

test("TEST is a case-insensitive whole word, including next to punctuation", async () => {
  const f = fixture();
  for (const items of [f.first, f.next, f.old, f.kai]) items.length = 0;
  for (const name of ["Celeste", "Contessa", "Testa", "Contest", "Test", "Client (tEsT)", "TEST-only"]) {
    f.first.push(row(name, ""));
  }
  const result = await syncClientTags(env, f.send, false);
  assert.equal(result.ok, true);
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].notice.note, "Monday rows without a valid email — Celeste, Contessa, Testa, Contest");
});

test("phone search accepts only a single exact match after normalizing digits", async () => {
  const phone = "+1 202 555 0101";
  const match = { id: "7", phone: "1 (202) 555-0101" };
  for (const [contacts, expected] of [
    [[match], "7"], [[match, { ...match, id: "8" }], null], [[{ id: "9", phone: "2025550101" }], null], [[], null],
  ] as const) {
    const send: typeof fetch = async input => {
      const url = new URL(String(input));
      assert.equal(url.pathname, "/api/3/contacts");
      assert.deepEqual([...url.searchParams], [["search", phone]]);
      return Response.json({ contacts });
    };
    assert.equal(await contactIdByPhone(phone, { base: "https://ac.invalid", key: "fixture", interval: 251, send }), expected);
  }
});

test("a rejected Monday token alerts Slack without AC calls or leaking upstream errors", async () => {
  const f = fixture();
  const failed = await syncClientTags(env, async (input, init) => new URL(String(input)).host === "api.monday.com"
    ? new Response("private error", { status: 401 }) : f.send(input, init), false);
  assert.equal(failed.reason, "monday_read_failed");
  assertStopped(f.notices, "monday_read_failed");
  assert.doesNotMatch(renderNotice(f.notices[0].notice), /private error/);
  assert.deepEqual(f.calls.map(c => c.url.host), ["bridge.invalid"]);
  assert.deepEqual(f.writes, []);
});

test("429 backs off, retries once and never falls through to phone on lookup failure", async () => {
  const f = fixture();
  f.first.splice(0, f.first.length, row("Fail", "fail@example.org", "+12025550101"));
  for (const items of [f.next, f.old, f.kai]) items.length = 0;
  const attempts: number[] = [];
  const result = await syncClientTags(env, async (input, init) => {
    if (!String(input).includes("contacts?email=")) return f.send(input, init);
    attempts.push(Date.now());
    return new Response(null, { status: 429 });
  }, false);
  assert.equal(result.reason, "ac_sync_failed");
  assertStopped(f.notices, "ac_sync_failed");
  assert.equal(attempts.length, 2);
  assert.ok(attempts[1] - attempts[0] >= 1490);
  assert.ok(f.calls.every(c => !c.url.searchParams.has("search")));
  assert.deepEqual(f.writes, []);
});

test("AC membership pages to the end and a prefix phone match cannot tag another buyer", async () => {
  const f = fixture();
  f.first.splice(0, f.first.length, row("Prefix", "prefix@example.org", "+12025550101"));
  for (const items of [f.old, f.kai]) items.length = 0;
  f.next.splice(0, 1);
  const offsets: string[] = [];
  const result = await syncClientTags(env, async (input, init) => {
    const params = new URL(String(input)).searchParams;
    if (params.has("tagid")) {
      offsets.push(params.get("offset")!);
      if (offsets.length === 1) return Response.json({ contacts: Array.from({ length: 100 }, (_, i) =>
        ({ id: String(i + 5), email: i + "@example.org" })) });
    }
    if (params.has("search")) return Response.json({ contacts: [{ id: "4", phone: "+120255501011" }] });
    return f.send(input, init);
  }, false);
  assert.equal(result.ok, true);
  assert.deepEqual(offsets, ["0", "100"]);
  assert.ok("counts" in result);
  assert.deepEqual(result.counts.client_bms, { seen: 2, tagged: 0, already: 1, notInAC: 1, wouldTag: 0 });
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.notices, []);
});
