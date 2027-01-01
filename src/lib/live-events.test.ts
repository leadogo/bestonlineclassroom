import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { scoreboardRegistrants } from "./ad-scoreboard-data.ts";
import { scoreboard } from "./ad-scoreboard.ts";
import { AILG_R, nextSession } from "./daily-schedule.ts";
import { roomEvent } from "./events.ts";
import { liveSession, saveAnswer, signupEvent } from "./live-events.ts";
import { joinLive } from "./live-links.ts";
import { liveConsent, registerInvitedLive, registerLive } from "./live-registration.ts";
import { joinUrl, parseRegisterBody, replayUrl } from "./registrants.ts";
import { zoned } from "./tz.ts";
import { tryZoom, zoomClient, type ZoomClient } from "./zoom-registration.ts";

// Exercise the real Supabase query builder without credentials or a remote database.
const dbWith = (send: typeof fetch) => createClient("https://db.invalid", "fixture", {
  global: { fetch: send }, auth: { persistSession: false, autoRefreshToken: false },
});
const sql = readFileSync(new URL("../../supabase/migrations/060_live_sessions.sql", import.meta.url), "utf8");
const dates = [...sql.matchAll(/\('([\w-]+)', '(2027-\d\d-\d\d)', '(\d+)'\)/g)];
const event = { slug: "ailg-l", full_title: "Live title", short_name: "AI Appointments LIVE Training" };
const sessions = dates.filter(row => row[1] === "ailg-l").map(([, , session_date]) => {
  const [y, m, d] = session_date.split("-").map(Number);
  const start = zoned(y, m, d, 19, 0, "America/New_York");
  return { event, event_id: "live", session_date, starts_at: start.toISOString(), ends_at: new Date(+start + 7200000).toISOString() };
});

test("060 uses all listed dates, including moved occurrence IDs, and selects until the exclusive end", async () => {
  assert.deepEqual(["ailg-l", "kai-live", "challenge"].map(slug => dates.filter(row => row[1] === slug).length), [24, 46, 44]);
  assert.ok(dates.some(row => row[2] === "2027-07-08" && row[3] === "1814914800000"));
  const db = dbWith(async url => {
    const q = new URL(String(url)).searchParams;
    assert.equal(q.get("event.slug"), "eq.ailg-l");
    assert.equal(q.get("event.join_mode"), "eq.zoom");
    assert.equal(q.get("order"), "starts_at.asc");
    assert.equal(q.get("limit"), "1");
    const date = q.get("session_date");
    const after = q.get("ends_at");
    if (!date) assert.ok(after?.startsWith("gt."));
    const rows = sessions.filter(s => date ? date === "eq." + s.session_date : s.ends_at > (after ?? "").slice(3));
    return Response.json(rows.slice(0, 1));
  });
  for (const [at, expected] of [
    ["2027-01-05T23:59:59Z", "2027-01-05"], ["2027-01-06T00:00:00Z", "2027-01-05"],
    ["2027-01-06T01:59:59Z", "2027-01-05"], ["2027-01-06T02:00:00Z", "2027-01-19"],
    ["2027-07-06T23:00:00Z", "2027-07-08"], ["2027-07-09T01:00:00Z", "2027-07-20"],
  ]) assert.equal((await liveSession(db, { now: new Date(at) }))?.details.session_date, expected);
  assert.equal((await liveSession(db, { date: "2027-01-05" }))?.details.session_start_iso, "2027-01-06T00:00:00.000Z");
  assert.equal((await liveSession(db, { date: "2027-03-16" }))?.details.session_start_iso, "2027-03-16T23:00:00.000Z");
  assert.equal(await liveSession(db, { now: new Date(sessions.at(-1)!.ends_at) }), null);
});

test("public next session switches at 7:00 PM ET and skips gaps in the schedule", async () => {
  const db = dbWith(async url => {
    const q = new URL(String(url)).searchParams;
    const after = q.get("starts_at");
    assert.ok(after && after.startsWith("gt."));
    assert.equal(q.has("ends_at"), false);
    return Response.json(sessions.filter(s => s.starts_at > after.slice(3)).slice(0, 1));
  });
  for (const [time, expected] of [
    ["18:59", "2027-01-05"], ["19:00", "2027-01-19"], ["19:01", "2027-01-19"],
  ]) {
    const now = new Date(`2027-01-05T${time}:00-05:00`);
    assert.equal((await liveSession(db, { by: "start", now }))?.details.session_date, expected);
  }
  assert.equal(await liveSession(db, { by: "start", now: new Date(sessions.at(-1)!.starts_at) }), null);
});

test("the recorded room retains its own schedule and URLs", () => {
  for (const slug of ["ailg-l", "kai-live", "challenge"]) assert.equal(roomEvent({ slug }), false);
  assert.equal(roomEvent({ slug: "other", join_mode: "zoom" }), false);
  assert.equal(roomEvent({ slug: "ailg-r", join_mode: null }), true);
  assert.equal(nextSession(AILG_R, new Date("2027-01-06T00:00:00Z")).date, "2027-01-06");
  assert.equal(joinUrl("abcdefghjkmn", "https://room.test"), "https://room.test/j/abcdefghjkmn");
  assert.equal(replayUrl("abcdefghjkmn", "https://room.test"), "https://room.test/replay/abcdefghjkmn");
});

const baseConsent = { consent_text: "Example opt-in", consent_version: "v4", sms_consent: false };
const consent = { ...baseConsent, consent_at: "2027-01-01T00:00:00.000Z", consent_ip: "2001:db8::1",
  consent_user_agent: "Mozilla/5.0", consent_page_url: "https://thefuturerealestateagent.com/live-training" };

test("live consent accepts missing evidence from older callers and drops only invalid fields", t => {
  const warn = t.mock.method(console, "warn", () => {});
  const missing = { ...baseConsent, consent_at: null, consent_ip: null, consent_user_agent: null, consent_page_url: null };
  assert.deepEqual(liveConsent(baseConsent), missing);
  assert.deepEqual(liveConsent({ ...baseConsent, consent_ip: "", consent_user_agent: "" }), missing);
  assert.equal(warn.mock.callCount(), 0);
  for (const [key, value] of [
    ["consent_at", "yesterday"], ["consent_at", "2027-02-30T12:00:00Z"],
    ["consent_ip", "192.0.2.2, 192.0.2.3"], ["consent_ip", "fe80::1%eth0"],
    ["consent_user_agent", "x".repeat(513)], ["consent_user_agent", "\ud800"], ["consent_user_agent", "a\0b"],
    ["consent_page_url", "javascript:alert(1)"], ["consent_page_url", { private: true }],
  ] as const) {
    warn.mock.resetCalls();
    assert.deepEqual(liveConsent({ ...consent, [key]: value }), { ...consent, [key]: null });
    assert.deepEqual(warn.mock.calls.map(c => c.arguments), [["[live] invalid consent evidence", key]]);
  }
});

test("live consent keeps the page origin, path and only allowlisted UTM fields", () => {
  const page = "https://user:password@example.invalid/live?email=private&utm_source=site&utm_source=second" +
    "&utm_medium=a%26b&utm_campaign=live&utm_term=test&utm_content=hero&utm_private=no&token=secret#private";
  assert.equal(liveConsent({ ...consent, consent_page_url: page })?.consent_page_url,
    "https://example.invalid/live?utm_source=site&utm_medium=a%26b&utm_campaign=live&utm_term=test&utm_content=hero");
});
const claim = { id: "seat", first_name: "Jordan", email: "test@example.invalid", webinar: "12345", occurrence: "1799193600000", lease: "2027-01-02T00:10:00Z", retry: false };
const seatDetails = { seat_date: sessions[0].session_date, starts_at: sessions[0].starts_at, ends_at: sessions[0].ends_at,
  title: event.full_title, short_name: event.short_name };
const saved = { zoom_join_url: "https://example.zoom.us/w/private", zoom_registrant_id: "private-id" };

test("registration returns pending before a 3s Zoom call, then reuses the saved seat and link", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date(sessions[0].starts_at) });
  const before = process.env;
  process.env = { ...before, live_confirmation_enabled: "0" };
  t.after(() => { process.env = before; });
  const tasks: Array<() => Promise<void>> = [];
  assert.equal(liveConsent({ ...consent, sms_consent: "false" }), null);
  assert.deepEqual(liveConsent(consent), consent);
  const parsed = parseRegisterBody({ ...claim, event: "ailg-l", registration_id: "11111111-1111-4111-8111-111111111111", session_date: "2027-07-01" });
  assert.ok(parsed.ok);
  let seat: Record<string, unknown> | undefined;
  let calls = 0;
  const db = dbWith(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith("/live_sessions")) return Response.json([sessions[0]]);
    if (pathname.endsWith("/live_link")) {
      assert.deepEqual(JSON.parse(String(init?.body)), { p_token: seat!.token, p_zoom: true });
      return Response.json([{ ...sessions[0], seat_id: claim.id, destination: seat!.zoom_join_url ?? null }]);
    }
    if (pathname.endsWith("/link_clicks")) return Response.json([]);
    if (pathname.endsWith("/claim_live_zoom")) return Response.json(claim);
    if (pathname.endsWith("/register_live")) {
      const { p_registration: row } = JSON.parse(String(init?.body));
      assert.equal(row.session_date, undefined);
      assert.equal(row.event_id, undefined);
      assert.equal(row.email, claim.email);
      assert.equal(row.site_registration_id, "11111111-1111-4111-8111-111111111111");
      const created = !seat;
      seat ??= row as Record<string, unknown>;
      return Response.json([{ ...seatDetails, seat_id: "seat", seat_token: seat.token, ready: !!seat.zoom_join_url, created }]);
    }
    assert.equal(init?.method, "PATCH");
    assert.equal(searchParams.get("id"), "eq.seat");
    Object.assign(seat!, JSON.parse(String(init?.body)));
    return Response.json([{ id: "seat" }]);
  });
  const fake: ZoomClient = async () => {
    calls++;
    await new Promise(resolve => setTimeout(resolve, 3000));
    return saved;
  };
  const signup = () => registerLive(db, parsed.input, consent, fake, undefined, task => tasks.push(task));
  const start = performance.now();
  const first = await (await signup()).json();
  assert.ok(performance.now() - start < 1000);
  assert.equal(first.zoom, "pending");
  assert.deepEqual(await (await signup()).json(), { ...first, created: false });
  assert.equal(calls, 0);
  assert.equal(tasks.length, 1);
  const waiting = await joinLive(db, first.token, null);
  assert.equal(waiting.headers.get("location"), "https://join.bookmoreshowings.com/?state=pending");
  await tasks.shift()!();
  const joined = await joinLive(db, first.token, null);
  assert.equal(joined.status, 302);
  assert.equal(joined.headers.get("location"), saved.zoom_join_url);
  const retry = await (await signup()).json();
  assert.equal(tasks.length, 0);
  assert.equal(calls, 1);
  assert.equal(first.created, true);
  assert.deepEqual(retry, { ...first, created: false, zoom: "ready" });
  assert.deepEqual(liveConsent(seat), consent);
  assert.doesNotMatch(JSON.stringify(first), /consent_|2001:db8|Mozilla/);
  assert.equal(seat?.zoom_join_url, saved.zoom_join_url);
  assert.equal(first.join_url, "https://join.bookmoreshowings.com/" + first.token);
  assert.equal(first.session_date, "2027-01-05");
  assert.equal(first.replay_url, "https://bestonlineclassroom.com/replay/" + first.token);
  assert.doesNotMatch(JSON.stringify(first), /private|zoom\.us|@|Jordan/);
});

test("the one-tap answer updates only the live seat and the last answer wins", async () => {
  let answer = "";
  const db = dbWith(async (url, init) => {
    assert.match(new URL(String(url)).pathname, /^\/rest\/v1\/rpc\/(?:kai_|challenge_)?save_live_answer$/);
    assert.equal(new URL(String(url)).search, "");
    const { p_token, p_want } = JSON.parse(String(init?.body));
    if (p_token !== "abcdefghjkmn") return Response.json(false);
    answer = p_want;
    return Response.json(true);
  });
  assert.ok(await saveAnswer(db, "abcdefghjkmn", "buyers"));
  assert.ok(await saveAnswer(db, "abcdefghjkmn", "listings"));
  assert.equal(await saveAnswer(db, "abcdefghjkm2", "learn_ai"), false);
  assert.equal(answer, "listings");
});

test("missing configuration, a failed Zoom call and a hung client leave the signup retryable", async () => {
  const db = dbWith(async () => Response.json(claim));
  assert.equal(await tryZoom(db, zoomClient({}), claim.id), "empty");
  assert.equal(await tryZoom(db, async () => { throw Error("provider error"); }, claim.id), "pending");
  assert.equal(await tryZoom(db, async () => new Promise(() => {}), claim.id, 10), "pending");
});

test("Zoom sends a supplied surname and logs only HTTP status and numeric error code", async t => {
  const warnings = t.mock.method(console, "warn", () => {});
  const env = { ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture" };
  const posts: unknown[] = [];
  const client = zoomClient(env, async (url, init) => {
    if (String(url).endsWith("/oauth/token")) return Response.json({ access_token: "fixture" });
    posts.push(JSON.parse(String(init?.body)));
    return Response.json({
      code: posts.length === 3 ? claim.email : 300,
      message: "The parameter is required: last_name. " + claim.email,
    }, { status: 400 });
  })!;
  const signal = new AbortController().signal;
  for (const row of [claim, { ...claim, first_name: "Jordan  de la Cruz" }, { ...claim, first_name: "Mary Ann", last_name: " Jones " }]) {
    assert.equal(await client(row, signal, async () => true, async () => true), null);
  }
  assert.deepEqual(posts, [
    { email: claim.email, first_name: "Jordan" },
    { email: claim.email, first_name: "Jordan", last_name: "de la Cruz" },
    { email: claim.email, first_name: "Mary Ann", last_name: "Jones" },
  ]);
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [
    ["[zoom] 400 code=300"], ["[zoom] 400 code=300"], ["[zoom] 400"],
  ]);
});

test("Zoom targets one occurrence, respects quota and recovers a lost response without a second POST", async () => {
  const env = { ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture" };
  let posts = 0;
  const client = zoomClient(env, async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === "/oauth/token") return Response.json({ access_token: "fixture" });
    assert.equal(u.pathname, "/v2/webinars/12345/registrants");
    if (init?.method === "POST") {
      posts++;
      assert.equal(u.searchParams.get("occurrence_ids"), claim.occurrence);
      return Response.json({ join_url: saved.zoom_join_url, registrant_id: saved.zoom_registrant_id });
    }
    assert.equal(u.searchParams.get("occurrence_id"), claim.occurrence);
    return Response.json({ registrants: [{ email: claim.email, id: saved.zoom_registrant_id, join_url: saved.zoom_join_url }] });
  })!;
  const signal = new AbortController().signal;
  assert.equal(await client(claim, signal, async () => false, async () => true), null);
  assert.deepEqual(await client(claim, signal, async () => true, async () => true), saved);
  assert.deepEqual(await client({ ...claim, retry: true }, signal, async () => false, async () => true), saved);
  assert.equal(posts, 1);
});

test("Zoom failure returns a pending seat and the retry worker can finish it", async () => {
  const parsed = parseRegisterBody({ ...claim, event: "ailg-l" });
  assert.ok(parsed.ok);
  const claims: Array<string | null> = [];
  let persisted = false;
  const db = dbWith(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith("/live_sessions")) return Response.json([sessions[0]]);
    if (pathname.endsWith("/register_live")) return Response.json([{ ...seatDetails, seat_id: claim.id, seat_token: "abcdefghjkmn", ready: false, created: true }]);
    if (pathname.endsWith("/claim_live_zoom")) {
      claims.push(JSON.parse(String(init?.body)).p_id);
      return Response.json([{ ...claim, retry: claims.length > 1 }]);
    }
    assert.equal(init?.method, "PATCH");
    assert.equal(searchParams.get("zoom_retry_at"), "eq." + claim.lease);
    assert.deepEqual(JSON.parse(String(init?.body)), { ...saved, zoom_retry_at: null, zoom_recovery_cursor: null });
    persisted = true;
    return Response.json([{ id: claim.id }]);
  });
  const tasks: Array<() => Promise<void>> = [];
  const response = await registerLive(db, parsed.input, consent, async () => { throw Error("fake outage"); }, undefined, task => tasks.push(task));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).zoom, "pending");
  assert.deepEqual(claims, []);
  await Promise.all(tasks.map(task => task()));
  assert.equal(persisted, false);
  assert.equal(await tryZoom(db, async job => job.retry ? saved : null, null), "ready");
  assert.deepEqual(claims, [claim.id, null]);
  assert.ok(persisted);
});

test("failed authentication and inconclusive recoveries never reserve a POST, and foreign URLs are rejected", async () => {
  const env = { ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture" };
  const signal = new AbortController().signal;
  let reservations = 0;
  const reserve = async () => { reservations++; return true; };
  const failed = zoomClient(env, async () => new Response(null, { status: 401 }))!;
  assert.equal(await failed(claim, signal, reserve, async () => true), null);
  const client = zoomClient(env, async (url, init) => {
    if (String(url).endsWith("/oauth/token")) return Response.json({ access_token: "fixture" });
    if (init?.method !== "POST") return new Response(null, { status: 503 });
    return Response.json({ registrant_id: "id", join_url: "https://zoom.us.example.invalid/w/fixture" });
  })!;
  assert.equal(await client({ ...claim, retry: true }, signal, reserve, async () => true), null);
  assert.equal(reservations, 0);
  assert.equal(await client(claim, signal, reserve, async () => true), null);
  assert.equal(reservations, 1);
});

test("a large recovery search resumes under a fresh lease and never re-registers an existing attendee", async () => {
  let cursor: string | null = null;
  let lease = 0;
  let posts = 0;
  const pages: number[] = [];
  const db = dbWith(async (url, init) => {
    const { pathname, searchParams } = new URL(String(url));
    if (pathname.endsWith("/claim_live_zoom")) {
      return Response.json([{ ...claim, retry: true, lease: String(++lease), recovery_cursor: cursor }]);
    }
    assert.equal(init?.method, "PATCH");
    assert.equal(searchParams.get("zoom_retry_at"), "eq." + lease);
    cursor = JSON.parse(String(init?.body)).zoom_recovery_cursor;
    return Response.json([{ id: claim.id }]);
  });
  const env = { ZOOM_ACCOUNT_ID: "fixture", ZOOM_CLIENT_ID: "fixture", ZOOM_CLIENT_SECRET: "fixture" };
  const client = zoomClient(env, async (url, init) => {
    const u = new URL(String(url));
    if (u.pathname === "/oauth/token") return Response.json({ access_token: "fixture" });
    if (init?.method === "POST") posts++;
    const page = Number(u.searchParams.get("next_page_token") ?? 1);
    pages.push(page);
    if (page === 6) return Response.json({ registrants: [{ email: claim.email, id: saved.zoom_registrant_id, join_url: saved.zoom_join_url }] });
    return Response.json({ registrants: [], next_page_token: String(page + 1) });
  });
  assert.equal(await tryZoom(db, client, null), "pending");
  assert.equal(cursor, "6");
  assert.equal(await tryZoom(db, client, null), "ready");
  assert.equal(cursor, null);
  assert.deepEqual(pages, [1, 2, 3, 4, 5, 6]);
  assert.equal(posts, 0);
});

test("a live opt-in before a recorded one cannot take credit for its ad or booking", async () => {
  const db = dbWith(async url => {
    const q = new URL(String(url)).searchParams;
    if (q.get("offset") !== "0") return Response.json([]);
    assert.match(q.get("select") ?? "", /event:events!inner\(slug\)/);
    assert.equal(q.get("silent"), "eq.false");
    const excluded = q.get("event.slug");
    const ignored = excluded?.match(/^not\.in\.\((.*)\)$/)?.[1].split(",") ?? [];
    const rows = [
      ...["ailg-l", "kai-live", "challenge"].map(slug => ({ slug, id: slug, ad: "live", created_at: "2027-01-05T19:00:00Z", email_hash: "same" })),
      { slug: "ailg-r", id: "recorded", ad: "room", created_at: "2027-01-05T20:00:00Z", email_hash: "same" },
    ];
    return Response.json(rows.filter(r => !ignored.includes(r.slug)));
  });
  const registrants = await scoreboardRegistrants(db, "2027-01-01");
  const rows = scoreboard({ since: "2027-01-01", spend: null, registrants, bookings: [{ registrant_id: "recorded", status: "scheduled" }] });
  assert.deepEqual(rows.map(r => [r.ad, r.optins, r.booked]), [["room", 1, 1]]);
});

test("picker still skips Vacation and returns the cached title after switching sync OFF", async () => {
  process.env.live_directory_enabled = "1";
  try {
    const db = dbWith(async url => {
      const q = new URL(String(url)).searchParams;
      assert.equal(q.get("status"), "neq.Vacation");
      assert.match(q.get("select")!, /directory/);
      return Response.json([{ ...sessions[1], directory: { title: "Moved" } }]);
    });
    const next = () => liveSession(db, { by: "start", now: new Date("2027-01-01") });
    const row = await next();
    assert.equal(row?.details.session_date, "2027-01-19");
    assert.equal(row.details.title, "Moved");
    delete process.env.live_directory_enabled;
    assert.deepEqual(await next(), row);
  } finally { delete process.env.live_directory_enabled; }
});

test("only the three supported live slugs are accepted without configuration", () => {
  for (const slug of ["ailg-l", "kai-live", "challenge"]) assert.equal(signupEvent(slug), slug);
  for (const slug of ["ailg-r", "kai-r", "unknown", "constructor", null]) assert.equal(signupEvent(slug), null);
});

function captureZoom() {
  const requests: { url: string; body?: unknown }[] = [];
  const zoom = zoomClient({ ZOOM_ACCOUNT_ID: "test", ZOOM_CLIENT_ID: "test", ZOOM_CLIENT_SECRET: "test" }, async (url, init) => {
    if (String(url).endsWith("/oauth/token")) return Response.json({ access_token: "test" });
    if (init?.method !== "POST") {
      requests.push({ url: String(url) });
      return Response.json({ registrants: [] });
    }
    requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return Response.json({ registrant_id: saved.zoom_registrant_id, join_url: saved.zoom_join_url });
  })!;
  return { zoom, requests };
}

const singleName = { email: claim.email, first_name: claim.first_name };
const kaiEndpoint = "https://api.zoom.us/v2/webinars/81730470332/registrants";
const kaiPost = { url: kaiEndpoint + "?occurrence_ids=1799280000000", body: { ...singleName, last_name: "Guest" } };

test("Katherine signup uses its own seat and Zoom occurrence without queuing AILG mail", async t => {
  const parsed = parseRegisterBody({ ...claim, event: "kai-live" });
  assert.ok(parsed.ok);
  const calls: string[] = [];
  const db = dbWith(async (url, init) => {
    const name = new URL(String(url)).pathname.split("/").at(-1)!;
    calls.push(name);
    if (name === "kai_register_live") return Response.json([{ ...seatDetails, seat_id: "kai", seat_token: "abcdefghjkm2", created: true }]);
    if (name === "claim_live_zoom") return Response.json([]);
    if (name === "kai_claim_live_zoom") return Response.json([{ ...claim, id: "kai", webinar: "81730470332", occurrence: "1799280000000" }]);
    if (name === "reserve_zoom_post") return Response.json(true);
    assert.equal(init?.method, "PATCH");
    return Response.json([{ id: "kai" }]);
  });
  const before = process.env;
  process.env = { ...before };
  t.after(() => { process.env = before; });
  delete process.env.kai_live_enabled;
  process.env.live_confirmation_enabled = "1";
  const { zoom, requests } = captureZoom();
  const tasks: Array<() => Promise<void>> = [];
  const response = await registerLive(db, parsed.input, consent, zoom, undefined, task => tasks.push(task));
  assert.equal((await response.json()).zoom, "pending");
  assert.deepEqual(calls, ["kai_register_live"]);
  assert.equal(tasks.length, 1);
  await tasks[0]();
  assert.deepEqual(calls, ["kai_register_live", "claim_live_zoom", "kai_claim_live_zoom", "reserve_zoom_post", "registrants"]);
  assert.deepEqual(requests, [kaiPost]);
});

test("Challenge prepares both Zoom occurrences and queues no confirmation", async t => {
  const parsed = parseRegisterBody({ ...claim, event: "challenge" });
  assert.ok(parsed.ok);
  const before = process.env;
  process.env = { ...before, live_confirmation_enabled: "1" };
  t.after(() => { process.env = before; });
  const db = dbWith(async (url, init) => {
    const name = new URL(String(url)).pathname.split("/").at(-1)!;
    if (name === "challenge_register_live") return Response.json([{ ...seatDetails,
      seat_date: "2027-01-11", starts_at: "2027-01-12T00:00Z", ends_at: "2027-01-12T02:00Z", seat_id: "one", seat_token: "abcdefghjkm2",
      created: true, day2_id: "two", day2_created: true, day2_start: "2027-01-13T00:00Z", day2_end: "2027-01-13T01:30Z" }]);
    if (name === "claim_live_zoom") return Response.json([]);
    if (name === "kai_claim_live_zoom") return Response.json([]);
    if (name === "challenge_claim_live_zoom") {
      const id = JSON.parse(String(init?.body)).p_id;
      return Response.json([{ ...claim, id, webinar: "85742914769", occurrence: id === "one" ? "1799712000000" : "1799798400000" }]);
    }
    if (name === "reserve_zoom_post") return Response.json(true);
    assert.equal(init?.method, "PATCH");
    return Response.json([{ id: "saved" }]);
  });
  const { zoom, requests } = captureZoom();
  const tasks: Array<() => Promise<void>> = [];
  const response = await registerLive(db, parsed.input, consent, zoom, undefined, task => tasks.push(task));
  assert.equal((await response.json()).zoom, "pending");
  assert.equal(requests.length, 0);
  assert.equal(tasks.length, 2);
  await Promise.all(tasks.map(task => task()));
  assert.deepEqual(requests.sort((a, b) => a.url.localeCompare(b.url)), ["1799712000000", "1799798400000"].map(id => ({
    url: "https://api.zoom.us/v2/webinars/85742914769/registrants?occurrence_ids=" + id,
    body: { ...singleName, last_name: "Guest" },
  })));
});

for (const caller of ["cron", "join"] as const) {
  test(`Katherine ${caller} checks for an existing registrant before retrying a single name`, async () => {
    const { zoom, requests } = captureZoom();
    let destination: string | null = null;
    const db = dbWith(async (url, init) => {
      const name = new URL(String(url)).pathname.split("/").at(-1);
      if (name === "live_link" || name === "claim_live_zoom") return Response.json([]);
      if (name === "kai_live_link") return Response.json([{ seat_id: claim.id, ends_at: "2099-01-07T02:00Z", destination }]);
      if (name === "kai_claim_live_zoom") {
        assert.deepEqual(JSON.parse(String(init?.body)), { p_id: caller === "cron" ? null : claim.id });
        return Response.json([{ ...claim, webinar: "81730470332", occurrence: "1799280000000", retry: true }]);
      }
      if (name === "reserve_zoom_post") return Response.json(true);
      if (name === "link_clicks") return Response.json([]);
      assert.equal(name, "registrants");
      destination = JSON.parse(String(init?.body)).zoom_join_url;
      return Response.json([{ id: claim.id }]);
    });
    if (caller === "cron") assert.equal(await tryZoom(db, zoom, null), "ready");
    else assert.equal((await joinLive(db, "abcdefghjkm2", zoom)).headers.get("location"), saved.zoom_join_url);
    assert.equal(destination, saved.zoom_join_url);
    assert.deepEqual(requests, [{ url: kaiEndpoint + "?occurrence_id=1799280000000&status=approved&page_size=300" }, kaiPost]);
  });
}

test("AILG still omits a missing surname and Katherine keeps a supplied full name", async () => {
  for (const kai of [false, true]) {
    const { zoom, requests } = captureZoom();
    const db = dbWith(async url => {
      const name = new URL(String(url)).pathname.split("/").at(-1);
      if (name === "claim_live_zoom") return Response.json(kai ? [] : [claim]);
      if (name === "kai_claim_live_zoom") return Response.json([{ ...claim, first_name: "Jordan de la Cruz" }]);
      if (name === "reserve_zoom_post") return Response.json(true);
      return Response.json([{ id: claim.id }]);
    });
    assert.equal(await tryZoom(db, zoom, claim.id), "ready");
    assert.deepEqual(requests[0].body, kai ? { ...singleName, last_name: "de la Cruz" } : singleName);
  }
});

test("one-tap registration dispatches normal first-seat callbacks once, including both Challenge nights", async t => {
  const prior = { ...process.env };
  t.after(() => { process.env = prior; });
  process.env.live_confirmation_enabled = "1";
  for (const kind of ["ailg-l", "kai-live", "challenge"]) {
    let created = true;
    const db = dbWith(async (url, init) => {
      assert.match(String(url), /rpc\/register_invited_live/);
      const body = JSON.parse(String(init?.body));
      assert.deepEqual(Object.keys(body).sort(), ["p_code", "p_hash", "p_tokens"]);
      const seat = { seat_id: "1", seat_token: "abcdefghjkmn", created, ready: false, night: 1 };
      return Response.json(kind === "challenge" ? [seat, { ...seat, seat_id: "2", night: 2 }] : [seat]);
    });
    const defer = t.mock.fn();
    const link = { kind, email: "jo@example.invalid", code: "aBc123xyz45" };
    const tap = () => registerInvitedLive(db, link, async () => null, defer);
    assert.equal(await tap(), "https://join.bookmoreshowings.com/abcdefghjkmn");
    const first = defer.mock.callCount();
    assert.ok(kind === "ailg-l" ? first >= 3 : first === (kind === "challenge" ? 3 : 2));
    created = false;
    await tap();
    assert.equal(defer.mock.callCount(), first);
  }
});
