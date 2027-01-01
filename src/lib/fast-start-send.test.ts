import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { accessToken, fastStartRecording, fastStartUrl, fastStartWelcome, withLogo } from "./fast-start.ts";
import { toHtml } from "./reminders.ts";

Object.assign(process.env, {
  SUPABASE_URL: "https://db.invalid", SUPABASE_SERVICE_ROLE_KEY: "fixture",
  POSTMARK_SERVER_TOKEN: "fixture", REMINDER_FROM: "team@example.invalid",
  VIP_WELCOME_ON: "1", FAST_START_SECRET: "fixture",
});
const { sendFastStartWelcome, sendFastStartRecordings } = await import("./fast-start-send.ts");
const { unlock, dbUnlockDeps } = await import("./fast-start-unlock.ts");

const payment = "pay_abc123";
const email = "buyer@example.invalid";
const page = fastStartUrl(accessToken(payment, "fixture"));
const now = new Date("2027-01-01T12:00:00Z");
type Mail = { Tag: string; To: string; Subject: string; TextBody: string; HtmlBody: string; TrackLinks: string };

function fixture(t: TestContext, slug: string) {
  const mail: Mail[] = [];
  const video = "https://fixture.invalid/" + slug + ".mp4";
  const event = { slug, video_url: video, timezone: "America/New_York", start_time: "19:00", video_seconds: 7200, days: [] };
  const purchase = { payment_id: payment, product: "katherine_starter_kit", status: "succeeded", registrant_id: "seat",
    email: null, welcome_sent_at: null, recording_sent_at: null };
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    const q = url.searchParams;
    if (url.href === "https://api.postmarkapp.com/email") {
      mail.push(JSON.parse(String(init.body)));
      return Response.json({ ErrorCode: 0 });
    }
    assert.equal(url.origin, "https://db.invalid");
    switch (url.pathname) {
      case "/rest/v1/purchases": {
        if (q.has("email")) return Response.json([]); // Only the linked seat has the original address.
        if (q.has("registrant_id")) assert.equal(q.get("registrant_id"), "in.(seat)");
        if (init.method === "PATCH") {
          assert.equal(q.get("payment_id"), "eq." + payment);
          const update = JSON.parse(String(init.body));
          for (const key of ["welcome_sent_at", "recording_sent_at"] as const) {
            if (!update[key]) continue;
            assert.equal(q.get(key), "is.null");
            if (purchase[key]) return Response.json([]);
          }
          Object.assign(purchase, update);
        }
        // A stale cron read can return an already claimed row.
        return Response.json([purchase]);
      }
      case "/rest/v1/registrants": {
        if (q.has("email")) {
          assert.equal(q.get("silent"), "eq.false");
          assert.equal(q.get("event.or"), "(slug.eq.ailg-l,slug.not.in.(ailg-l,kai-live,challenge))");
          return Response.json([{ id: "seat" }]);
        }
        assert.equal(q.get("id"), "eq.seat");
        const joined = q.get("select")?.includes("event:events(slug)");
        return Response.json([{ first_name: "Jane", email, event_id: "workshop", session_date: "2020-07-09", event: joined ? { slug } : null }]);
      }
      case "/rest/v1/events": return Response.json([event]);
      case "/rest/v1/live_sessions": return Response.json([{ ends_at: "2020-07-10T01:00:00Z", recording_url: video }]);
      default: throw Error("Unexpected fixture request " + url);
    }
  });
  return { mail, video };
}

function check(message: Mail, tag: string, to: string, copy: { subject: string; text: string }) {
  assert.equal(message.Tag, tag);
  assert.equal(message.To, to);
  assert.equal(message.Subject, copy.subject);
  assert.equal(message.TextBody, copy.text);
  assert.equal(message.HtmlBody, withLogo(toHtml(copy.text)));
  assert.equal(message.TrackLinks, "None");
}

for (const [slug, welcome, recording] of [
  ["ailg-l", "fast-start-welcome-live", "fast-start-recording-live"],
  ["ailg-r", "fast-start-welcome", "fast-start-recording"],
]) {
  test(slug + " webhook, Larry resend and recording follow the purchased seat", async t => {
    const { mail, video } = fixture(t, slug);
    const copy = fastStartWelcome("Jane", page);
    assert.equal(await sendFastStartWelcome(payment), "sent");
    assert.equal(await sendFastStartWelcome(payment), "skipped");
    assert.equal(mail.length, 1);
    check(mail[0], welcome, email, copy);

    const ask = { product: "fast-start", asked_by: "fixture", email };
    const deps = dbUnlockDeps(process.env);
    assert.equal((await unlock(ask, deps)).status, "resent");
    check(mail[1], welcome, email, copy);
    const corrected = "corrected@example.invalid";
    assert.equal((await unlock({ ...ask, email: corrected, receipt: payment }, deps)).status, "resent");
    check(mail[2], welcome, corrected, copy);

    assert.equal((await sendFastStartRecordings(now, true)).sent, 0);
    assert.equal((await sendFastStartRecordings(now)).sent, 1);
    assert.equal((await sendFastStartRecordings(now)).sent, 0);
    assert.equal(mail.length, 4);
    check(mail[3], recording, corrected, fastStartRecording("Jane", video, page));
  });
}

test("welcome script --copy keeps the buyer's live tag and link", async t => {
  const { mail } = fixture(t, "ailg-l");
  const copy = "team@example.invalid";
  const argv = process.argv;
  try {
    process.argv = ["node", "fast-start-welcome.ts", payment, "--copy", copy];
    await import("../../scripts/fast-start-welcome.ts");
  } finally {
    process.argv = argv;
  }
  assert.equal(mail.length, 2);
  check(mail[0], "fast-start-welcome-live", email, fastStartWelcome("Jane", page));
  assert.deepEqual(mail[1], { ...mail[0], To: copy });
  assert.equal(await sendFastStartWelcome(payment, copy), "skipped");
  assert.equal(mail.length, 2);
});

test("other live events retain the original welcome tag", async t => {
  const { mail } = fixture(t, "kai-live");
  assert.equal(await sendFastStartWelcome(payment), "sent");
  assert.equal(mail[0].Tag, "fast-start-welcome");
});
