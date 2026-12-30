import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { EventRow } from "./events.ts";

// Import the real transports only after installing isolated fixture settings.
Object.assign(process.env, {
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  POSTMARK_SERVER_TOKEN: "fixture", REMINDER_FROM: "William Kabrall <william@example.invalid>",
  REPLY_TO: "admin@bookmoreshowings.com", NEXT_PUBLIC_APP_URL: "https://bestonlineclassroom.com",
  SKOOL_URL: "https://skool.example.invalid",
});
const { sendConfirmation } = await import("./mailer.ts");
const person = { id: "seat", first_name: "Ana", token: "abcdefghjkmn", email: "ana@example.invalid" };

test("recorded AILG-R Postmark request including the folded invite matches the Calgary address snapshot", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-12-28T12:00:00Z") });
  let payload = "";
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (String(url) === "https://api.postmarkapp.com/email") payload = String(init.body);
    else assert.match(String(url), /^https:\/\/db\.invalid\/rest\/v1\/registrants/);
    return Response.json({});
  });
  const event = { slug: "ailg-r", title: "AI For Agents Masterclass", host_name: "William Kabrall",
    timezone: "America/New_York", confirmation: {} } as EventRow;
  const result = await sendConfirmation(person, event, { date: "2027-01-05",
    start: new Date("2027-01-06T00:00Z"), end: new Date("2027-01-06T02:00Z") });
  assert.ok(result.ok);
  assert.equal(createHash("sha256").update(payload).digest("hex"), "ed1c8032679f784a23c00a5768347372f3c6c927056285f30792aeed12cd4880");
});

const { createClient } = await import("@supabase/supabase-js");
const { joinLive } = await import("./live-links.ts");
const { registerLive, liveConsent } = await import("./live-registration.ts");

type Message = {
  Subject: string; To: string; ReplyTo: string; TextBody: string; HtmlBody: string;
  Attachments: { Name: string; ContentType: string; Content: string }[];
};

function fixture(t: import("node:test").TestContext, mode = "1", date = "2027-01-05") {
  const start = new Date(date === "2027-01-05" ? "2027-01-06T00:00Z" : "2027-03-16T23:00Z");
  const times = { starts_at: start, ends_at: new Date(+start + 7200000) };
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2027-03-16T22:55Z") });
  process.env.live_confirmation_enabled = mode;
  delete process.env.LIVE_CONFIRMATION_TEST_EMAILS;
  t.after(() => { delete process.env.live_confirmation_enabled; delete process.env.LIVE_CONFIRMATION_TEST_EMAILS; });
  const tasks: (() => Promise<void>)[] = [];
  const defer = (task: () => Promise<void>) => { tasks.push(task); };
  const messages: Message[] = [];
  const sent = new Set<string>();
  const state = { created: false, unavailable: false, fail: false };
  const mock = async (input: URL | RequestInfo, init?: RequestInit) => {
    const { hostname, pathname, searchParams: q } = new URL(String(input));
    const body = JSON.parse(String(init?.body ?? "{}"));
    if (hostname === "api.postmarkapp.com") {
      messages.push(body);
      return Response.json({ ErrorCode: state.fail ? 406 : 0 });
    }
    assert.equal(hostname, "db.invalid");
    switch (pathname.split("/").at(-1)) {
      case "register_live": {
        const created = !state.created;
        state.created = true;
        return Response.json([{ seat_id: person.id, seat_token: person.token, created, ready: true, seat_date: date, ...times }]);
      }
      case "live_link": return Response.json([{ seat_id: person.id, ends_at: "2027-01-06T02:00Z" }]);
      case "reseat_live_link":
        return Response.json([{ seat_id: "later", session_date: "2027-03-16", ends_at: "2027-03-17T01:00Z", destination: "https://zoom.us/w/fixture" }]);
      case "link_clicks": return Response.json([]);
      case "registrants": {
        assert.equal(q.get("id"), "eq." + person.id);
        assert.equal(q.get("confirmation_sent_at"), "is.null");
        if (init?.method === "PATCH") {
          assert.equal(body.confirmation_sent_at, new Date().toISOString());
          sent.add(person.id);
          return Response.json([]);
        }
        assert.equal(q.get("event.slug"), "eq.ailg-l");
        assert.equal(q.get("event.join_mode"), "eq.zoom");
        assert.equal(q.get("blocked_at"), "is.null");
        assert.equal(q.get("no_email"), "eq.false");
        assert.ok(!q.has("token"));
        if (sent.has(person.id) || state.unavailable) return Response.json([]);
        return Response.json([{ ...person, session_date: date, event: { host_name: "William Kabrall" } }]);
      }
      case "live_sessions": {
        assert.equal(q.get("session_date"), "eq." + date);
        return Response.json([{ event_id: "live", session_date: date, ...times,
          event: { slug: "ailg-l", short_name: "AI Appointments LIVE Training" } }]);
      }
      default: throw Error("Unexpected fixture request");
    }
  };
  t.mock.method(globalThis, "fetch", mock);
  const db = createClient("https://db.invalid", "fixture", { global: { fetch: mock } });
  const consent = liveConsent({ consent_text: "Approved", consent_version: "v1", sms_consent: false })!;
  const register = () => registerLive(db, { ...person, event: "ailg-l", phone: "", source: "site",
    session_date: null, registration_id: null, attribution: {} }, consent, null, undefined, defer);
  const join = () => joinLive(db, person.token, null);
  const flush = () => Promise.all(tasks.splice(0).map(task => task()));
  return { register, join, flush, tasks, messages, sent, state };
}

function checkInvite(message: Message, token: string, start: string, end: string) {
  assert.equal(message.To, person.email);
  assert.equal(message.Subject, "You're in. Here's your link");
  assert.equal(message.ReplyTo, "admin@bookmoreshowings.com");
  assert.equal(message.Attachments.length, 1);
  const [file] = message.Attachments;
  assert.equal(file.Name, "invite.ics");
  assert.equal(file.ContentType, "text/calendar; method=REQUEST");
  const ics = Buffer.from(file.Content, "base64").toString().replace(/\r\n /g, "");
  const link = "https://join.bookmoreshowings.com/" + token;
  for (const line of ["METHOD:REQUEST", "DTSTART:" + start, "DTEND:" + end, "LOCATION:" + link,
    "DESCRIPTION:Your private link to join: " + link, "ORGANIZER;CN=William Kabrall:mailto:" + message.ReplyTo]) {
    assert.ok(ics.includes(line), line);
  }
  assert.ok(message.TextBody.includes(link));
  assert.ok(message.TextBody.includes("https://join.bookmoreshowings.com/calendar/" + token));
  assert.ok(message.TextBody.includes("Unsubscribe https://bestonlineclassroom.com/u/" + token));
  assert.match(message.TextBody, /Block off 2 hours/);
  assert.doesNotMatch(ics, /just over an hour/);
  assert.match(message.TextBody, /Please reply YES to confirm your seat/);
  assert.match(message.TextBody, /William Kabrall, 1100 8 Ave SW Ste 222, Calgary, AB T2P 3T8/);
  assert.doesNotMatch(message.TextBody + ics, /zoom\.us|%AILGL_|%FIRSTNAME%/);
}

test("repeat signup sends one January invite and a retry skips the stamped seat", async t => {
  const f = fixture(t);
  await Promise.all([f.register(), f.register()]);
  assert.equal(f.tasks.length, 1);
  assert.equal(f.messages.length, 0);
  const [retry] = f.tasks;
  await f.flush();
  await retry();
  assert.equal(f.messages.length, 1);
  checkInvite(f.messages[0], person.token, "20270106T000000Z", "20270106T020000Z");
  assert.match(f.messages[0].HtmlBody, /<strong>Your seat is saved for Tuesday, January 5 at 7:00 PM ET \(4 PM Pacific\).<\/strong>/);
  assert.deepEqual([...f.sent], ["seat"]);
});

test("concurrent old-link clicks reseat and redirect without a second confirmation even when ON", async t => {
  const f = fixture(t);
  const responses = await Promise.all([f.join(), f.join()]);
  for (const response of responses) {
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "https://zoom.us/w/fixture");
  }
  assert.equal(f.tasks.length, 0);
  assert.equal(f.messages.length, 0);
  assert.equal(f.sent.size, 0);
});

test("OFF queues nothing for signup or reseating", async t => {
  const f = fixture(t, "");
  await f.register();
  await f.join();
  assert.equal(f.tasks.length, 0);
  assert.equal(f.messages.length, 0);
});

test("team mode needs an exact allowed destination", async t => {
  const f = fixture(t, "team");
  process.env.LIVE_CONFIRMATION_TEST_EMAILS = "other-" + person.email;
  await f.register();
  await f.flush();
  assert.equal(f.messages.length, 0);
});

test("team mode sends a March invite to an exact allowed signup", async t => {
  const f = fixture(t, "team", "2027-03-16");
  process.env.LIVE_CONFIRMATION_TEST_EMAILS = "other@example.invalid, ANA@example.invalid";
  await f.register();
  await f.flush();
  assert.equal(f.messages.length, 1);
  checkInvite(f.messages[0], person.token, "20270316T230000Z", "20270317T010000Z");
  assert.match(f.messages[0].TextBody, /Tuesday, March 16/);
  assert.deepEqual([...f.sent], ["seat"]);
});

test("ineligible seats never get a sent stamp", async t => {
  const f = fixture(t);
  f.state.unavailable = true;
  assert.equal((await f.register()).status, 200);
  await f.flush();
  assert.equal(f.messages.length, 0);
  assert.equal(f.sent.size, 0);
});

test("a Postmark failure leaves the signup usable and unstamped", async t => {
  const f = fixture(t);
  t.mock.method(console, "error", () => {});
  f.state.fail = true;
  assert.equal((await f.register()).status, 200);
  await f.flush();
  assert.equal(f.messages.length, 1);
  assert.equal(f.sent.size, 0);
});
