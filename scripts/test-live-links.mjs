// A built Next server and a loopback PostgREST fixture. Never follow a redirect.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

const host = "join.bookmoreshowings.com";
const origin = "https://" + host;
const path = "/abcdefghjkmn";
const destination = "https://us06web.zoom.us/w/123?tk=fixture";
const session = { starts_at: "2099-01-06T00:00:00Z", ends_at: "2099-01-06T02:00:00Z",
  event_id: "live", session_date: "2099-01-05", short_name: "AI Appointments LIVE Training" };
const seat = { ...session, seat_id: "s", destination };
let result = seat;
const dates = [session, { ...session, session_date: "2099-03-17", starts_at: "2099-03-17T23:00:00Z", ends_at: "2099-03-18T01:00:00Z" }];
let upcoming = dates;
let lookups = 0;
let limits = 0;
const taps = [];
const fixture = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  res.setHeader("Content-Type", "application/json");
  const send = value => res.end(JSON.stringify(value));
  switch (req.url.split("?")[0].split("/").at(-1)) {
    case "live_link":
      lookups++;
      const { p_token, p_zoom } = JSON.parse(body);
      assert.equal(p_token, path.slice(1));
      assert.equal(typeof p_zoom, "boolean");
      return send(result ? [{ ...result, destination: p_zoom ? result.destination : null }] : []);
    case "reseat_live_link":
      return send([]);
    case "link_clicks":
      taps.push(JSON.parse(body));
      return send([]);
    case "live_sessions":
      const query = new URL(req.url, origin).searchParams;
      assert.match(query.get("starts_at") ?? query.get("ends_at"), /^gt\./);
      if (query.get("event_id") === "eq.live") {
        assert.equal(query.get("select"), "session_date,starts_at,ends_at");
        assert.equal(query.get("session_date"), "gte." + result.session_date);
        return send(upcoming.slice(Number(query.get("offset"))));
      }
      return send([{ ...session, event: { slug: "ailg-l", short_name: seat.short_name } }]);
    case "allow_live_recovery":
      limits++;
      return send(false);
    default: throw Error("Unexpected database request");
  }
});

async function run(enabled) {
  const port = 3197;
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", POSTMARK_SERVER_TOKEN: "", REGISTER_SECRET: "fixture",
      SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port, SUPABASE_SERVICE_ROLE_KEY: "fixture",
      live_events_enabled: enabled ? "1" : "0" }, stdio: "ignore",
  });
  const exited = once(child, "exit");
  async function call(url, headers = {}, method = "GET", body) {
    const req = http.request({ hostname: "127.0.0.1", port, path: url, method, headers: { host, "user-agent": "Mozilla/5.0 (iPhone)", ...headers } });
    const response = once(req, "response");
    req.end(body);
    const [res] = await response;
    let html = "";
    for await (const chunk of res) html += chunk;
    assert.ok(!html.includes("zoom.us") && !html.includes("fixture@example"));
    return { status: res.statusCode, location: res.headers.location, headers: res.headers, html };
  }
  const recover = (email, from = origin) => {
    const body = new URLSearchParams({ email }).toString();
    return call("/recover", { origin: from, "content-type": "application/x-www-form-urlencoded", "content-length": body.length }, "POST", body);
  };
  try {
    for (let i = 0; i < 100; i++) {
      if (child.exitCode !== null) throw Error("Next exited early");
      if (await call("/").catch(() => null)) break;
      await delay(100);
    }
    assert.match((await call("/", { host: "watch.bookmoreshowings.com" })).html, /Your session link is in your email/);
    assert.equal((await call(path, { host: "bestonlineclassroom.com" })).status, 404);
    assert.equal((await call("/admin")).status, 404);
    const calendar = "/calendar" + path;
    if (!enabled) {
      assert.equal((await call(calendar)).status, 404);
      assert.equal((await call(calendar + "/apple")).status, 404);
      assert.equal((await call(path)).status, 404);
      assert.equal((await recover("fixture@example.invalid")).status, 404);
      assert.equal(lookups + limits, 0);
      return;
    }
    const home = await call("/");
    assert.match(home.html, /Email my link/);
    assert.match(home.html, /name="robots" content="noindex, nofollow"/);
    for (const res of [await call(path, {}, "HEAD"), await call(path, { "user-agent": "Slackbot" }),
      await call(path, { "sec-purpose": "prefetch" })]) {
      assert.equal(res.status, 204);
      assert.equal(res.location, undefined);
    }
    assert.equal(lookups, 0);
    const live = await call(path + "?next=ignore");
    assert.equal(live.status, 302);
    assert.equal(live.location, destination);
    assert.match(live.headers["cache-control"], /no-store/);
    assert.match(live.headers["x-robots-tag"], /noindex/);
    assert.equal(live.headers["referrer-policy"], "no-referrer");
    result = null;
    assert.equal((await call(path)).location, origin + "/?state=invalid");
    result = { ...seat, destination: null };
    assert.equal((await call(path)).location, origin + "/?state=pending");
    const pending = await call("/?state=pending");
    assert.match(pending.html, /Your link will be ready shortly/);
    assert.doesNotMatch(pending.html, /in a minute/);
    result = { ...seat, ends_at: "2020-01-01T00:00:00Z" };
    assert.equal((await call(path)).location, origin + "/?state=next");
    const early = await call("/?state=next");
    assert.match(early.html, /Your next session is \w+, January 5 at 7:00 PM ET\. Open this link again from 6:45 PM ET\./);
    assert.doesNotMatch(early.html, /session has ended|Sign up for the training/);
    const ended = await call("/?state=ended");
    assert.match(ended.html, /This session has ended/);
    assert.match(ended.html, /January 5/);
    assert.deepEqual(taps, [{ path: "zoom", outcome: "live", event_id: "live", registrant_id: "s", session_date: seat.session_date }]);
    upcoming = [];
    assert.equal((await call(calendar + "/ics")).location, origin + "/?state=ended");
    // Even an expired registration can download the remaining dates.
    upcoming = dates;
    assert.equal((await call(calendar + "/external")).status, 404);
    assert.equal((await call(calendar + "/ics", { "user-agent": "Slackbot" })).status, 204);
    assert.equal((await call(calendar + "/google", {}, "HEAD")).status, 204);
    assert.equal((await call(calendar + "/ics", { host: "watch.bookmoreshowings.com" })).status, 404);
    const choose = await call(calendar);
    assert.equal(choose.status, 200);
    assert.match(choose.html, /Add to your calendar/);
    assert.match(choose.html, /Google and Outlook add your next session/);
    assert.ok(choose.html.includes("Apple / all dates (.ics)"));
    assert.equal(taps.length, 1);
    for (const provider of ["apple", "ics", "google", "outlook"]) {
      assert.ok(choose.html.includes(calendar + "/" + provider));
      const entry = await call(calendar + "/" + provider);
      assert.equal(entry.headers["referrer-policy"], "no-referrer");
      assert.match(entry.headers["cache-control"], /no-store/);
      if (provider === "google" || provider === "outlook") {
        assert.equal(entry.status, 302);
        const url = new URL(entry.location);
        const google = provider === "google";
        assert.equal(url.hostname, google ? "calendar.google.com" : "outlook.office.com");
        assert.equal(url.searchParams.get("location"), origin + path);
        const details = url.searchParams.get(google ? "details" : "body");
        assert.ok(details.includes("All AILG Live dates: " + origin + calendar + "/ics"));
        assert.doesNotMatch(details, /zoom\.us/);
        if (google) assert.equal(url.searchParams.get("dates"), "20990106T000000Z/20990106T020000Z");
        else assert.equal(url.searchParams.get("startdt"), "2099-01-06T00:00:00.000Z");
      } else {
        assert.equal(entry.status, 200);
        assert.match(entry.headers["content-type"], /text\/calendar/);
        assert.match(entry.headers["content-disposition"], provider === "apple" ? /^inline/ : /^attachment/);
        assert.equal(entry.html.match(/BEGIN:VEVENT/g)?.length, 2);
        assert.match(entry.html, /DTSTART:20990106T000000Z/);
        assert.match(entry.html, /DTSTART:20990317T230000Z/);
        assert.match(entry.html, /TRIGGER:-PT15M/);
        assert.ok(entry.html.includes("LOCATION:" + origin + path));
      }
      assert.deepEqual(taps.at(-1), { path: "calendar", src: provider, outcome: "add",
        event_id: "live", session_date: session.session_date, registrant_id: "s" });
    }
    assert.equal(taps.length, 5);
    assert.equal((await recover("fixture@example.invalid", "https://other.invalid")).status, 404);
    for (const address of ["fixture@example.invalid", "nobody@example.invalid"]) {
      const res = await recover(address);
      assert.equal(res.status, 303);
      assert.equal(res.location, origin + "/?state=sent");
    }
    for (let i = 0; i < 50 && limits !== 2; i++) await delay(50);
    assert.equal(limits, 2);
  } finally {
    child.kill();
    await exited;
  }
}
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
try {
  await run(false);
  await run(true);
  console.log("Join host, personal redirects, private tap counts and recovery passed");
} finally {
  fixture.close();
}
