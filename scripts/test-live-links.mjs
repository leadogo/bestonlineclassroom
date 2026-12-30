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
const kaiPath = "/abcdefghjkm3";
const kaiSeat = { ...seat, event_id: "kai", seat_id: "k", short_name: "Katherine AI Live",
  starts_at: "2099-01-07T00:00:00Z", ends_at: "2099-01-07T02:00:00Z", session_date: "2099-01-06" };
const challengePath = "/abcdefghjkm4";
const pair = { ...seat, event_id: "challenge", short_name: "2-Day Challenge", seat_date: seat.session_date,
  day2_start: kaiSeat.starts_at, day2_end: "2099-01-07T01:30:00Z" };
let kaiSession = kaiSeat;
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
      if (p_token === kaiPath.slice(1) || p_token === challengePath.slice(1)) return send([]);
      assert.equal(p_token, path.slice(1));
      assert.equal(typeof p_zoom, "boolean");
      return send(result ? [{ ...result, destination: p_zoom ? result.destination : null }] : []);
    case "challenge_pair":
      assert.equal(JSON.parse(body).p_date, seat.session_date);
      return send([pair]);
    case "challenge_live_link":
      if (JSON.parse(body).p_token === path.slice(1)) return send([]);
      assert.equal(JSON.parse(body).p_token, challengePath.slice(1));
      return send([{ ...pair, destination: JSON.parse(body).p_zoom ? destination : null }]);
    case "kai_live_link":
      if (JSON.parse(body).p_token === path.slice(1)) return send([]);
      if (JSON.parse(body).p_token === challengePath.slice(1)) return send([]);
      assert.equal(JSON.parse(body).p_token, kaiPath.slice(1));
      return send([{ ...kaiSeat, destination: JSON.parse(body).p_zoom ? destination : null }]);
    case "reseat_live_link":
      return send([]);
    case "link_clicks":
      taps.push(JSON.parse(body));
      return send([]);
    case "live_sessions":
      const query = new URL(req.url, origin).searchParams;
      assert.match(query.get("starts_at") ?? query.get("ends_at"), /^gt\./);
      if (query.get("event_id") === "eq.kai") {
        assert.equal(query.get("session_date"), "gte." + kaiSeat.session_date);
        assert.equal(query.get("select"), "session_date,starts_at,ends_at");
        return send([kaiSession]);
      }
      if (query.get("event_id") === "eq.live") {
        assert.equal(query.get("select"), "session_date,starts_at,ends_at");
        assert.equal(query.get("session_date"), "gte." + result.session_date);
        assert.equal(query.get("limit"), "1");
        assert.equal(query.get("status"), "neq.Vacation");
        return send(upcoming.slice(0, 1));
      }
      return send([{ ...session, event: { slug: "ailg-l", short_name: seat.short_name } }]);
    case "allow_live_recovery":
      limits++;
      return send(false);
    default: throw Error("Unexpected database request");
  }
});

async function run(checkPair = false) {
  const port = Number(process.env.LINKS_TEST_PORT || 3197);
  const child = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
    env: { PATH: process.env.PATH, NEXT_TELEMETRY_DISABLED: "1", POSTMARK_SERVER_TOKEN: "", REGISTER_SECRET: "fixture",
      SUPABASE_URL: "http://127.0.0.1:" + fixture.address().port, SUPABASE_SERVICE_ROLE_KEY: "fixture",
      }, stdio: "ignore",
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
    if (checkPair) {
      const challengePending = await call("/?state=pending&event=challenge");
      assert.ok(challengePending.html.includes("<title>AI Realtor Challenge</title>"));
      assert.match(challengePending.html, />AI Realtor Challenge<\/p>/);
      assert.equal((await call(challengePath)).location, destination);
      const file = await call("/calendar" + challengePath + "/ics");
      assert.match(file.headers["content-disposition"], /challenge.ics/);
      assert.match(file.html, /SUMMARY:AI Realtor Challenge • Day 1 • AI Appointments/);
      assert.match(file.html, /SUMMARY:AI Realtor Challenge • Day 2 • AI Day/);
      assert.equal(file.html.match(/BEGIN:VCALENDAR/g).length, 1);
      assert.equal(file.html.match(/BEGIN:VEVENT/g).length, 2);
      assert.equal(new Set(file.html.match(/UID:.+/g)).size, 2);
      assert.match(file.html, /DTSTART:20990106T000000Z/);
      assert.match(file.html, /DTEND:20990106T020000Z/);
      assert.match(file.html, /DTSTART:20990107T000000Z/);
      assert.match(file.html, /DTEND:20990107T013000Z/);
      assert.equal(file.html.split("LOCATION:" + origin + challengePath).length, 3);
      assert.ok(!file.html.includes("zoom.us"));
      assert.equal((await call(kaiPath)).location, destination);
      const ics = await call("/calendar" + kaiPath);
      assert.match(ics.html, /SUMMARY:Katherine AI Live/);
      assert.match(ics.html, /DTSTART:20990107T000000Z/);
      assert.match(ics.html, /DTEND:20990107T020000Z/);
      assert.ok(ics.html.includes("LOCATION:" + origin + kaiPath));
      assert.match(ics.headers["content-disposition"], /katherine-ai-live.ics/);
      assert.equal(taps.at(-1).event_id, "kai");
      kaiSession = { ...kaiSeat, session_date: "2099-03-18", starts_at: "2099-03-18T23:00:00Z", ends_at: "2099-03-19T01:00:00Z" };
      const summer = await call("/calendar" + kaiPath + "/ics");
      assert.match(summer.html, /DTSTART:20990318T230000Z/);
      assert.match(summer.html, /DTEND:20990319T010000Z/);
      const google = new URL((await call("/calendar" + kaiPath + "/google")).location);
      assert.equal(google.searchParams.get("dates"), "20990318T230000Z/20990319T010000Z");
      const pending = await call("/?state=pending&event=kai-live");
      assert.match(pending.html, /Katherine AI Live/);
      assert.match(pending.html, /thefuturerealestateagent.com\/katherine/);
      result = seat;
      assert.equal((await call(path)).location, destination);
      const editor = new URL((await call(calendar + "/google")).location);
      assert.equal(editor.searchParams.get("text"), seat.short_name);
      assert.equal(editor.searchParams.get("location"), origin + path);
      return;
    }
    const home = await call("/");
    assert.doesNotMatch(home.html, /Email my link|action="\/recover"/);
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
    assert.equal((await call(calendar)).location, origin + "/?state=next");
    assert.equal((await call(calendar + "/ics")).location, origin + "/?state=next");
    // An expired registration can add the next date without claiming a seat.
    upcoming = dates;
    assert.equal((await call(calendar + "/external")).status, 404);
    assert.equal((await call(calendar + "/ics", { "user-agent": "Slackbot" })).status, 204);
    assert.equal((await call(calendar + "/google", {}, "HEAD")).status, 204);
    assert.equal((await call(calendar + "/ics", { host: "watch.bookmoreshowings.com" })).status, 404);
    assert.equal((await call(calendar, {}, "HEAD")).status, 204);
    assert.equal((await call(calendar, { "user-agent": "Slackbot" })).status, 204);
    assert.equal(taps.length, 1);
    for (const [provider, agent] of [
      ["apple", "iPhone"], ["apple", "iPad"], ["apple", "Macintosh"], ["google", "Android"], ["google", "Windows NT"],
      ["apple"], ["ics"], ["google"], ["outlook"],
    ]) {
      const entry = agent ? await call(calendar, { "user-agent": "Mozilla/5.0 (" + agent + ")" }) : await call(calendar + "/" + provider);
      assert.equal(entry.headers["referrer-policy"], "no-referrer");
      assert.match(entry.headers["cache-control"], /no-store/);
      if (provider === "google" || provider === "outlook") {
        assert.equal(entry.status, 302);
        const url = new URL(entry.location);
        const google = provider === "google";
        assert.equal(url.hostname, google ? "calendar.google.com" : "outlook.office.com");
        assert.equal(url.searchParams.get("location"), origin + path);
        const details = url.searchParams.get(google ? "details" : "body");
        assert.equal(details, "Your private link to join the training: " + origin + path);
        assert.doesNotMatch(details, /zoom\.us/);
        if (google) assert.equal(url.searchParams.get("dates"), "20990106T000000Z/20990106T020000Z");
        else {
          assert.equal(url.searchParams.get("startdt"), "2099-01-06T00:00:00.000Z");
          assert.equal(url.searchParams.get("enddt"), "2099-01-06T02:00:00.000Z");
        }
      } else {
        assert.equal(entry.status, 200);
        assert.match(entry.headers["content-type"], /text\/calendar/);
        assert.match(entry.headers["content-disposition"], provider === "apple" ? /^inline/ : /^attachment/);
        assert.equal(entry.html.match(/BEGIN:VEVENT/g)?.length, 1);
        assert.match(entry.html, /DTSTART:20990106T000000Z/);
        assert.match(entry.html, /DTEND:20990106T020000Z/);
        assert.match(entry.html, /TRIGGER:-PT15M/);
        assert.ok(entry.html.includes("LOCATION:" + origin + path));
      }
      assert.deepEqual(taps.at(-1), { path: "calendar", src: provider, outcome: "add",
        event_id: "live", session_date: session.session_date, registrant_id: "s" });
    }
    assert.equal(taps.length, 10);
    upcoming = dates.slice(1);
    const later = await call(calendar);
    assert.match(later.html, /DTSTART:20990317T230000Z/);
    assert.match(later.html, /DTEND:20990318T010000Z/);
    assert.ok(later.html.includes("LOCATION:" + origin + path));
    assert.equal((await recover("fixture@example.invalid", "https://other.invalid")).status, 404);
    for (const address of ["fixture@example.invalid", "nobody@example.invalid"]) {
      const res = await recover(address);
      assert.equal(res.status, 404);
    }
    assert.equal(limits, 0);
  } finally {
    child.kill();
    await exited;
  }
}
fixture.listen(0, "127.0.0.1");
await once(fixture, "listening");
try {
  await run();
  await run(true);
  console.log("Join host, personal redirects, private tap counts and recovery passed");
} finally {
  fixture.close();
}
