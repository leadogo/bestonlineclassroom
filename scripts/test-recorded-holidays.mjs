// Exercise the production build with a fixed Eastern clock and an in-memory Classroom fixture.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import next from "next";

test("recorded holiday dates agree across signup, room, playback and the push guard", async t => {
  Object.assign(process.env, {
    LARRY_BRIDGE_SECRET: "", REGISTER_SECRET: "fixture", CRON_SECRET: "fixture",
    SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
    ACTIVECAMPAIGN_API_URL: "https://ac.invalid", ACTIVECAMPAIGN_API_KEY: "fixture",
  });
  const event = {
    id: "rec", slug: "ailg-r", title: "Fixture training", host_name: "Fixture", days: [],
    timezone: "America/New_York", start_time: "19:00", video_seconds: 8386, video_url: "https://fixture.invalid/video",
  };
  const seat = { id: "seat", event_id: event.id, token: "abcdefghjkmn", first_name: "Fixture", event };
  const realFetch = globalThis.fetch;
  const guests = [], unexpected = [];
  let days = [];
  globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.hostname === "ac.invalid" && req.method === "GET") {
      return Response.json({ contacts: [], contactAutomations: [], campaign: { send_amt: "0", uniqueopens: "0", unsubscribes: "0" } });
    }
    if (url.hostname !== "db.invalid") {
      unexpected.push(url.hostname);
      throw Error("Outbound request blocked");
    }
    if (url.pathname === "/rest/v1/ailgr_off_days") {
      assert.equal(req.method, "GET");
      return days ? Response.json(days.map(date => ({ date }))) : new Response(null, { status: 503 });
    }
    if (url.pathname === "/rest/v1/events") return Response.json([event]);
    if (url.pathname === "/rest/v1/registrants" && req.method === "POST") {
      guests.push(await req.json());
      return Response.json(seat);
    }
    if (url.pathname === "/rest/v1/registrants" && (url.searchParams.has("token") || url.searchParams.has("email"))) {
      return Response.json([seat]);
    }
    return Response.json([]);
  };
  const app = next({ dev: false });
  await app.prepare();
  const server = createServer(app.getRequestHandler());
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  t.after(async () => {
    server.close();
    await app.close();
    globalThis.fetch = realFetch;
  });
  const call = (path, body) => realFetch(origin + path, {
    headers: { authorization: "Bearer fixture" }, redirect: "manual",
    method: body ? "POST" : "GET", body: JSON.stringify(body),
  });
  t.mock.timers.enable({ apis: ["Date"] });
  const fallback = ["2026-12-24", "2026-12-25"];
  for (days of [[], null]) {
    const response = await call("/api/ailgr/off-days");
    assert.match(response.headers.get("cache-control"), /s-maxage=30/);
    assert.deepEqual(await response.json(), { dates: days ?? fallback });
  }
  const synced = ["2027-12-24", "2027-12-25"];
  for (const [day, date, guard, stored = []] of [
    ["2026-12-25", "2026-12-26", "blackout", fallback],
    ["2026-12-25", "2026-12-25", "not a push day"],
    ["2026-12-31", "2026-12-31", undefined],
    ["2027-01-01", "2027-01-01", "not a push day"],
    ["2027-12-24", "2027-12-26", "blackout", synced],
    ["2027-12-25", "2027-12-26", "blackout", synced],
    ["2027-12-31", "2027-12-31", "not a push day", synced],
  ]) {
    days = stored;
    assert.deepEqual(await (await call("/api/ailgr/off-days")).json(), { dates: stored });
    seat.session_date = "2026-12-22";
    t.mock.timers.setTime(Date.parse(day + "T10:00:00-05:00"));
    const registration = await call("/api/register", { event: event.slug, first_name: "Fixture", email: "fixture@example.invalid" });
    assert.equal((await registration.json()).session_date, date);
    const guest = await call("/api/guest", { slug: event.slug, session_date: day, first_name: "Fixture" });
    assert.equal(guest.status, 200);
    assert.equal(guests.at(-1).session_date, date);
    const calendar = await call("/c/" + seat.token);
    assert.ok((await calendar.text()).includes("UID:" + seat.token + "-" + date + "@"));

    t.mock.timers.setTime(Date.parse(day + "T17:50:00-05:00"));
    const push = await call("/api/cron/push-day?dry=1");
    assert.equal(push.status, 200);
    const result = await push.json();
    assert.equal(result.skipped, guard);
    if (!guard) {
      assert.equal(result.dry, true);
      assert.equal(result.date, day);
      assert.ok(result.group);
    }

    seat.session_date = day;
    t.mock.timers.setTime(Date.parse(day + "T19:10:00-05:00"));
    const holiday = day !== date;
    const roster = await call("/api/registrants/day");
    assert.equal((await roster.json()).session.date, date);
    for (const path of ["/w/ailg-r", "/w/ailg-r?sd=" + day, "/j/" + seat.token]) {
      const page = await call(path);
      assert.equal(page.status, 200);
      const html = await page.text();
      if (holiday && stored === synced) assert.match(html, /no training session today.*Sunday, December 26/);
      else if (holiday) assert.match(html, /no training session on Dec 24–25\. Our next training session is Saturday, December 26/);
      else {
        assert.doesNotMatch(html, /off for the holidays|no training session today/);
        if (path !== "/w/ailg-r") assert.ok(html.includes(day), path);
      }
    }
    const video = await call("/api/video?token=" + seat.token);
    assert.equal(video.status, holiday ? 403 : 200);
    if (!holiday) assert.equal((await video.json()).url, event.video_url);
  }
  assert.deepEqual(unexpected, []);
});
