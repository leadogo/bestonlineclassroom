import assert from "node:assert/strict";
import { createHmac, hkdfSync } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { recoverLink } from "./live-recovery.ts";
import { joinLive, nextSessionNote } from "./live-links.ts";
import { validZoomUrl, zoomClient } from "./zoom-registration.ts";

test("only HTTPS Zoom hosts without credentials or unusual ports can receive a join", () => {
  assert.ok(validZoomUrl("https://us06web.zoom.us/w/123?tk=fixture"));
  for (const url of ["https://zoom.us.evil.invalid/", "https://evilzoom.us", "https://zoom.us@evil.invalid",
    "https://user@zoom.us", "http://zoom.us", "https://zoom.us:1234", "https://zoom.us/\n", null]) {
    assert.equal(validZoomUrl(url), false);
  }
});

test("at 7:30 PM ET recovery rate limits lookups and mails only tonight's branded link", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-05T19:30:00-05:00") });
  const email = "fixture@example.invalid";
  let networkAllowed = true;
  let recipientAllowed = true;
  const calls: string[] = [];
  const key = hkdfSync("sha256", "test", "", "bestonlineclassroom/live-recovery/v1", 32);
  const digest = (value: string) => createHmac("sha256", Buffer.from(key)).update(value).digest("hex");
  let found = true;
  let lookups = 0;
  let sent = 0;
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    const { pathname, searchParams: q } = new URL(String(url));
    assert.ok(!String(url).includes("fixture%40"));
    if (pathname.endsWith("/allow_live_recovery")) {
      const keys = JSON.parse(String(init?.body));
      if (keys.p_network !== null) {
        assert.deepEqual(keys, { p_network: digest("192.0.2.1"), p_recipient: null });
        calls.push("network");
        return Response.json(networkAllowed);
      }
      calls.push("recipient");
      assert.deepEqual(keys, { p_network: null, p_recipient: digest(email) });
      return Response.json(recipientAllowed);
    }
    if (pathname.endsWith("/live_sessions")) {
      lookups++;
      assert.equal(q.get("ends_at"), "gt.2027-01-06T00:30:00.000Z");
      assert.equal(q.has("starts_at"), false);
      assert.equal(q.get("event.slug"), "eq.ailg-l");
      return Response.json([{ event_id: "live", session_date: "2027-01-05", event: { slug: "ailg-l" },
        starts_at: "2027-01-06T00:00:00Z", ends_at: "2027-01-06T02:00:00Z" }]);
    }
    assert.equal(q.get("event_id"), "eq.live");
    assert.equal(q.get("session_date"), "eq.2027-01-05");
    assert.equal(q.get("blocked_at"), "is.null");
    assert.equal(q.get("select"), "email,token");
    calls.push("lookup");
    return Response.json(found ? [{ email, token: "abcdefghjkmn" }] : []);
  } } });
  const recover = (address: string) => recoverLink(db, address, "192.0.2.1", "test", async mail => {
    calls.push("send");
    sent++;
    assert.equal(mail.to, email);
    assert.ok(mail.text.includes("https://join.bookmoreshowings.com/abcdefghjkmn"));
    assert.equal(mail.trackLinks, false);
    return { ok: true };
  });
  await recover("  FIXTURE@example.invalid ");
  assert.equal(sent, 1);
  assert.deepEqual(calls.splice(0), ["network", "lookup", "recipient", "send"]);
  found = false;
  await recover("unknown@example.invalid");
  assert.deepEqual(calls.splice(0), ["network", "lookup"]);
  found = true;
  recipientAllowed = false;
  await recover(email);
  assert.deepEqual(calls.splice(0), ["network", "lookup", "recipient"]);
  networkAllowed = false;
  await recover(email);
  await recover("other," + email);
  assert.deepEqual(calls, ["network"]);
  assert.equal(lookups, 3);
  assert.equal(sent, 1);
});

test("the early join note uses the Eastern session day and 15-minute window across DST", () => {
  const early = Date.parse("2027-01-19T23:44:59Z");
  assert.equal(nextSessionNote("2027-01-20T00:00:00Z", early + 1000), null);
  assert.equal(nextSessionNote("2027-01-20T00:00:00Z", early),
    "Your next session is Tuesday, January 19 at 7:00 PM ET. Open this link again from 6:45 PM ET.");
  assert.equal(nextSessionNote("2027-03-16T23:00:00Z", early),
    "Your next session is Tuesday, March 16 at 7:00 PM ET. Open this link again from 6:45 PM ET.");
});

for (const finished of [true, false]) {
  test(`an empty Zoom claim rechecks the current seat once while signup ${finished ? "finishes" : "is still pending"}`, async t => {
    const token = "abcdefghjkmn";
    const target = "https://us06web.zoom.us/w/saved";
    let destination: string | null = null;
    let reads = 0, claims = 0, clicks = 0;
    const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/live_link")) {
        assert.deepEqual(JSON.parse(String(init?.body)), { p_token: token, p_zoom: true });
        reads++;
        return Response.json([{ seat_id: "new", ends_at: new Date(Date.now() + 60_000).toISOString(), destination }]);
      }
      if (path.endsWith("/claim_live_zoom")) {
        claims++;
        if (finished) setTimeout(() => { destination = target; }, 50);
        return Response.json([]);
      }
      if (path.endsWith("/kai_claim_live_zoom") || path.endsWith("/challenge_claim_live_zoom")) return Response.json([]);
      assert.ok(path.endsWith("/link_clicks"));
      clicks++;
      return Response.json([]);
    } } });
    const zoom = t.mock.fn(async () => null);
    const response = await joinLive(db, token, zoom);
    assert.equal(response.status, finished ? 302 : 303);
    assert.equal(response.headers.get("location"), finished ? target : "https://join.bookmoreshowings.com/?state=pending");
    assert.deepEqual([reads, claims, zoom.mock.callCount(), clicks], [2, 1, 0, Number(finished)]);
  });
}

test("a current pending seat respects the daily Zoom reset and any later provider retry time", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-19T20:00:00Z") });
  const warnings = t.mock.method(console, "warn", () => {});
  const retries: string[] = [];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    const path = new URL(String(url)).pathname;
    if (path.endsWith("/live_link")) return Response.json([{ seat_id: "current", ends_at: "2027-01-20T02:00:00Z", destination: null }]);
    if (path.endsWith("/claim_live_zoom")) return Response.json([{ id: "current", first_name: "Fixture", email: "fixture@example.invalid", lease: "lease", webinar: "123", occurrence: "1800403200000" }]);
    if (path.endsWith("/reserve_zoom_post")) return Response.json(true);
    assert.equal(init?.method, "PATCH");
    retries.push(JSON.parse(String(init.body)).zoom_retry_at);
    return Response.json([]);
  } } });
  for (const delay of ["60", "18000"]) {
    const client = zoomClient({ ZOOM_CLIENT_ID: "fake", ZOOM_CLIENT_SECRET: "fake", ZOOM_ACCOUNT_ID: "fake" }, async url =>
      String(url).endsWith("/oauth/token") ? Response.json({ access_token: "fake" }) :
        Response.json({ code: "429", message: "Daily rate limit of (3) for fixture@example.invalid" }, { status: 429, headers: { "Retry-After": delay } }));
    const response = await joinLive(db, "abcdefghjkmn", client);
    assert.equal(response.headers.get("location"), "https://join.bookmoreshowings.com/?state=pending");
  }
  assert.deepEqual(retries, ["2027-01-20T00:00:00.000Z", "2027-01-20T01:00:00.000Z"]);
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [["[zoom] 429 code=429"], ["[zoom] 429 code=429"]]);
});

for (const status of [201, 429]) {
  test(`Jan 5 link at Jan 19 6:55 PM ET claims the new occurrence (Zoom ${status})`, async t => {
    t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-19T18:55:00-05:00") });
    const warnings = t.mock.method(console, "warn", () => {});
    const token = "abcdefghjkmn";
    const email = "fixture@example.invalid";
    const target = "https://us06web.zoom.us/w/new";
    const lease = "2027-01-20T00:00:00Z";
    const posts: string[] = [];
    const clicks: unknown[] = [];
    let saved: string | null = null;
    let retryAt: string | null = lease;
    const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(String(url));
      const body = JSON.parse(String(init?.body));
      switch (pathname.split("/").at(-1)) {
        case "live_link":
          assert.deepEqual(body, { p_token: token, p_zoom: true });
          return Response.json([{ seat_id: "old", session_date: "2027-01-05", ends_at: "2027-01-06T02:00:00Z", destination: null }]);
        case "reseat_live_link":
          assert.equal(body.p_token, token);
          assert.match(body.p_new_token, /^[a-z2-9]{12}$/);
          return Response.json([{ seat_id: "new", event_id: "live", session_date: "2027-01-19",
            starts_at: "2027-01-20T00:00:00Z", ends_at: "2027-01-20T02:00:00Z", destination: saved }]);
        case "claim_live_zoom":
          assert.equal(body.p_id, "new");
          return Response.json([{ id: "new", email, first_name: "Fixture", lease, webinar: "12345", occurrence: "1800403200000", retry: false }]);
        case "reserve_zoom_post":
          assert.deepEqual(body, { p_id: "new", p_lease: lease });
          return Response.json(true);
        case "registrants":
          assert.equal(searchParams.get("id"), "eq.new");
          assert.equal(searchParams.get("zoom_retry_at"), "eq." + lease);
          assert.equal(searchParams.get("zoom_join_url"), "is.null");
          if (status === 429) assert.deepEqual(Object.keys(body), ["zoom_retry_at"]);
          retryAt = body.zoom_retry_at;
          saved = body.zoom_join_url ?? null;
          return Response.json([{ id: "new" }]);
        case "link_clicks":
          clicks.push(body);
          return Response.json([]);
        default: throw Error("Unexpected query");
      }
    } } });
    const client = zoomClient({ ZOOM_CLIENT_ID: "fake", ZOOM_CLIENT_SECRET: "fake", ZOOM_ACCOUNT_ID: "fake" }, async (url, init) => {
      if (String(url).endsWith("/oauth/token")) return Response.json({ access_token: "fake" });
      assert.equal(init?.method, "POST");
      assert.equal(JSON.parse(String(init.body)).email, email);
      posts.push(String(url));
      return Response.json(status === 429 ? { message: "Private details " + email } : { registrant_id: "new", join_url: target }, { status });
    });
    const response = await joinLive(db, token, client);
    assert.deepEqual(posts, ["https://api.zoom.us/v2/webinars/12345/registrants?occurrence_ids=1800403200000"]);
    if (status === 429) {
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), "https://join.bookmoreshowings.com/?state=pending");
      assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [["[zoom] 429"]]);
      assert.equal(saved, null);
      assert.equal(retryAt, "2027-01-20T00:00:00.000Z");
      assert.deepEqual(clicks, []);
    } else {
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), target);
      assert.equal(retryAt, null);
      assert.deepEqual(clicks, [{ path: "zoom", outcome: "live", event_id: "live", registrant_id: "new", session_date: "2027-01-19" }]);
    }
  });
}

test("a moved date still uses the verified Zoom window and saved personal URL", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-03-17T23:10Z") });
  const destination = "https://zoom.us/w/123?tk=fixture";
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    if (String(url).endsWith("/live_link")) {
      assert.equal(JSON.parse(String(init?.body)).p_zoom, true);
      return Response.json([{ seat_id: "s", session_date: "2027-03-18", ends_at: "2027-03-18T01:00Z", destination }]);
    }
    assert.match(String(url), /link_clicks/);
    return Response.json([]);
  } } });
  const response = await joinLive(db, "abcdefghjkmn", null);
  assert.equal(response.headers.get("location"), destination);
});
