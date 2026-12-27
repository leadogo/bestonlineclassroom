import assert from "node:assert/strict";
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

test("recovery limits before looking up the current seat and mails only its branded link", async () => {
  const email = "fixture@example.invalid";
  let allowed = true;
  let found = true;
  let lookups = 0;
  let sent = 0;
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    const { pathname, searchParams: q } = new URL(String(url));
    assert.ok(!String(url).includes("fixture%40"));
    if (pathname.endsWith("/allow_live_recovery")) {
      const keys = JSON.parse(String(init?.body));
      assert.match(keys.p_network, /^[0-9a-f]{64}$/);
      assert.match(keys.p_recipient, /^[0-9a-f]{64}$/);
      return Response.json(allowed);
    }
    if (pathname.endsWith("/live_sessions")) {
      lookups++;
      assert.equal(q.get("event.slug"), "eq.ailg-l");
      return Response.json([{ event_id: "live", session_date: "2099-01-05", event: { slug: "ailg-l" },
        starts_at: "2099-01-06T00:00:00Z", ends_at: "2099-01-06T02:00:00Z" }]);
    }
    assert.equal(q.get("event_id"), "eq.live");
    assert.equal(q.get("session_date"), "eq.2099-01-05");
    assert.equal(q.get("blocked_at"), "is.null");
    assert.equal(q.get("select"), "email,token");
    return Response.json(found ? [{ email, token: "abcdefghjkmn" }] : []);
  } } });
  const recover = (address: string) => recoverLink(db, address, "192.0.2.1", "test", async mail => {
    sent++;
    assert.equal(mail.to, email);
    assert.ok(mail.text.includes("https://join.bookmoreshowings.com/abcdefghjkmn"));
    assert.equal(mail.trackLinks, false);
    return { ok: true };
  });
  await recover("  FIXTURE@example.invalid ");
  assert.equal(sent, 1);
  found = false;
  await recover("unknown@example.invalid");
  allowed = false;
  await recover(email);
  await recover("other," + email);
  assert.equal(lookups, 2);
  assert.equal(sent, 1);
});
