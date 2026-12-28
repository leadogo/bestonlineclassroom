import assert from "node:assert/strict";
import { createHmac, hkdfSync } from "node:crypto";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { recoverLink } from "./live-recovery.ts";
import { validZoomUrl } from "./zoom-registration.ts";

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
