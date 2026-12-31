import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createClient } from "@supabase/supabase-js";
import { checkCheckout, checkoutNotice, runCheckoutChecks } from "./katherine-checkout.ts";
import { noticeIssues, renderNotice, type Notice } from "./slack.ts";

const site = "https://thefuturerealestateagent.com";
const target = site + "/katherine/checkout";
const start = Date.parse("2027-01-07T00:00:00Z");
const minute = 60_000;
const at = (minutes: number) => start - minutes * minute;

function fixture(t: TestContext) {
  Object.assign(process.env, { REGISTER_SECRET: "register", BMS_OPS_URL: "https://bridge.invalid", LARRY_BRIDGE_SECRET: "mock" });
  const claims = new Set<string>();
  const posts: { channel: string; persona: string; strict: boolean; notice: Notice }[] = [];
  const requests: string[] = [];
  const f = { location: target, buy: 307, page: 200, plan: 200, onSale: true, delivered: true };
  const db = createClient("https://db.invalid", "fake", { global: { fetch: async (url, init) => {
    const { pathname, searchParams: params } = new URL(String(url));
    if (pathname.endsWith("/live_sessions")) {
      assert.equal(params.get("event.slug"), "eq.kai-live");
      assert.equal(params.get("status"), "eq.On");
      assert.match(params.get("select")!, /events!inner/);
      const [gt, lte] = params.getAll("starts_at");
      return Response.json([0, 7].map(days => new Date(start + days * 86400000))
        .filter(day => day.getTime() > Date.parse(gt.slice(3)) && day.getTime() <= Date.parse(lte.slice(4)))
        .map(day => ({ event_id: "kai", starts_at: day.toISOString(),
          session_date: new Date(day.getTime() - 3600000).toISOString().slice(0, 10) })));
    }
    assert.ok(pathname.endsWith("/katherine_checkout_checks"));
    if (init?.method === "PATCH") return new Response(null, { status: 204 });
    assert.equal(init?.method, "POST");
    const key = String(init.body);
    if (claims.has(key)) return Response.json({ code: "23505" }, { status: 409 });
    claims.add(key);
    return new Response(null, { status: 201 });
  } } });
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    requests.push(url);
    const auth = new Headers(init.headers).get("authorization");
    if (url === "https://bridge.invalid/api/internal/persona-post") {
      assert.equal(auth, "Bearer mock");
      posts.push(JSON.parse(String(init.body)));
      return Response.json({ ok: f.delivered });
    }
    assert.equal(init.cache, "no-store");
    assert.ok(init.signal);
    if (url === site + "/api/live/kai-plan") {
      assert.equal(init.redirect, "error");
      assert.equal(auth, "Bearer register");
      return Response.json({ onSale: f.onSale }, { status: f.plan });
    }
    assert.equal(auth, null);
    assert.equal(init.redirect, "manual");
    if (url === site + "/katherine/buy") return new Response(null, { status: f.buy, headers: { location: f.location } });
    assert.equal(url, f.location);
    return new Response(null, { status: f.page });
  });
  return { f, requests, claims, posts, run: (time: number, dry = false) => runCheckoutChecks(db, dry, time) };
}

test("only On kai-live checks at T-60 and T-5, once per session and slot across overlapping cron runs", async t => {
  const { run, posts, claims, requests } = fixture(t);
  for (const n of [61, 58, 30, 5.01, 3, 0]) assert.deepEqual(await run(at(n)), []);
  assert.equal(requests.length, 0);
  await Promise.all([run(at(60)), run(at(60)), run(at(59))]);
  await run(at(5));
  await run(at(4.1));
  await run(at(60) + 7 * 86400000);
  assert.equal(claims.size, 3);
  assert.deepEqual(posts.map(p => p.notice.headline), [
    "Katherine checkout OK (T-60)", "Katherine checkout OK (T-5)", "Katherine checkout OK (T-60)",
  ]);
  for (const p of posts) {
    assert.equal(p.channel, "C06GMSENYRY");
    assert.equal(p.persona, "katherine");
    assert.equal(p.strict, true);
    assert.equal(renderNotice(p.notice).split("\n").length, 1);
  }
});

test("failed page and paused plan both alert Main. TEST runs once independently of the schedule", async t => {
  const { run, posts, f } = fixture(t);
  f.page = 503;
  await run(at(59.5));
  f.page = 200;
  f.onSale = false;
  await run(at(5));
  await run(at(5), true);
  await run(at(5), true);
  assert.deepEqual(posts.map(p => p.notice.headline), [
    "Katherine checkout FAILED: checkout returned 503", "Katherine checkout FAILED: plan not on sale",
    "TEST Katherine checkout FAILED: plan not on sale",
  ]);
  for (const p of posts) {
    assert.equal(p.channel, "C06GMSENYRY");
    assert.equal(p.persona, "katherine");
    assert.equal(p.strict, true);
    assert.equal(p.notice.note, "Main: point katherine_buy_target at the backup link.");
    assert.deepEqual(noticeIssues(p.notice), []);
  }
  assert.equal(checkoutNotice("TEST", null).headline, "TEST Katherine checkout OK");
  assert.match(renderNotice(checkoutNotice("T-5", "<!channel> & <@user>")), /&lt;!channel&gt; &amp; &lt;@user&gt;/);
});

test("bad redirects, a closed offer redirect and unavailable Whop fail. Hosted checkout gets no bearer", async t => {
  const { f, requests } = fixture(t);
  f.buy = 200;
  assert.equal(await checkCheckout(), "buy redirect missing");
  f.buy = 307;
  f.location = "https://whop.com.evil.invalid/";
  assert.equal(await checkCheckout(), "unsafe buy redirect");
  assert.ok(!requests.includes(f.location));
  f.location = "https://whop.com/checkout/plan_QjtHK0cjVcJfJ/";
  f.page = 307;
  assert.equal(await checkCheckout(), "checkout returned 307");
  f.page = 200;
  f.plan = 503;
  assert.equal(await checkCheckout(), "Whop check unavailable");
  f.plan = 200;
  assert.equal(await checkCheckout(), null);
});

test("ambiguous Slack delivery surfaces an error and never double-posts", async t => {
  const { f, run, posts } = fixture(t);
  f.delivered = false;
  await assert.rejects(run(at(60)), /delivery/);
  assert.deepEqual(await run(at(59)), ["duplicate"]);
  assert.equal(posts.length, 1);
});

test("register bearer only reads the singleton, and cannot trigger the cron or production proof", async t => {
  Object.assign(process.env, { REGISTER_SECRET: "register", CRON_SECRET: "cron", SUPABASE_URL: "https://db.invalid",
    SUPABASE_SERVICE_ROLE_KEY: "fake" });
  const { GET: read } = await import("../app/api/live/kai-buy-target/route.ts");
  const { GET, POST } = await import("../app/api/cron/katherine-checkout/route.ts");
  const request = (token: string) => new Request("https://site.invalid", { headers: { authorization: "Bearer " + token } });
  const fetch = t.mock.method(globalThis, "fetch", async (url: string) => {
    const u = new URL(url);
    assert.equal(u.pathname, "/rest/v1/katherine_settings");
    assert.equal(u.searchParams.get("key"), "eq.katherine_buy_target");
    return Response.json([{ target }]);
  });
  assert.equal((await GET(request("register"))).status, 401);
  assert.equal((await POST(request("register"))).status, 401);
  assert.equal((await read(request("cron"))).status, 401);
  assert.equal(fetch.mock.callCount(), 0);
  const response = await read(request("register"));
  assert.match(response.headers.get("cache-control")!, /no-store/);
  assert.deepEqual(await response.json(), { target });
  fetch.mock.mockImplementationOnce(async () => Response.json([]));
  assert.deepEqual(await (await read(request("register"))).json(), { target: null });
});
