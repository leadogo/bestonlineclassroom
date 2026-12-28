import assert from "node:assert/strict";
import test from "node:test";
import { createClient } from "@supabase/supabase-js";
import { challengeBookings } from "./challenge-bookings.ts";
import { bookingUrl, challengeDay } from "./challenge-booking.ts";
import { confirmation, confirmationUrl } from "./challenge-confirmation.ts";
import { confirmationUrl as liveConfirmation } from "./ailg-confirmation.ts";

const event = "https://app.iclosed.io/e/leadogo/book-more-showings-private-community-demo";
test("Challenge fixes the event and campaign, preserves the session day and accepts only safe tracking", () => {
  for (const term of ["d1", "d2"]) {
    const expected = event + "?utm_campaign=challenge&utm_term=" + term;
    for (const rid of ["abcdefghjkmn", "12345678-1234-4321-8123-123456789012"]) {
      assert.equal(bookingUrl({ rid, utm_term: term, utm_content: "chat", utm_campaign: "ailg-live" }), expected + "&utm_content=chat&rid=" + rid);
    }
  }
  assert.equal(challengeDay("2027-01-11", "d2"), "d2");
});

test("Challenge links without an explicit day leave utm_term for booking date matching", () => {
  const base = event + "?utm_campaign=challenge";
  assert.equal(bookingUrl({}), base);
  for (const utm_content of ["qr", "text", "email"]) {
    assert.equal(bookingUrl({ utm_content }), base + "&utm_content=" + utm_content);
  }
  for (const bad of ["bad&key=1", "https://other.invalid", ["d1", "d2"], "me@example.org"]) {
    assert.equal(bookingUrl({ url: bad, rid: bad, utm_campaign: bad, utm_content: bad, utm_term: bad }), base);
  }
});

test("a missing Day 2 session logs and skips only that booking in a mixed batch", async t => {
  const warn = t.mock.method(console, "warn", () => {});
  const saved: string[] = [];
  const db = createClient("https://fixture.invalid", "fixture", { global: { fetch: async (url, init) => {
    switch (new URL(String(url)).pathname.split("/").at(-1)) {
      case "events": return Response.json([{ id: "challenge" }]);
      case "live_sessions": return Response.json([{ session_date: "2027-01-11", session: "d1" }]);
      case "bookings": saved.push(JSON.parse(String(init?.body)).external_id); return Response.json([]);
      default: throw Error("Unexpected fixture request");
    }
  } } });
  const booked_at = "2027-01-13T01:00:00Z";
  const result = await challengeBookings(db, [
    { external_id: "before", booked_at, utm_term: "d1" },
    { external_id: "missing", booked_at, utm_term: "d2" },
    { external_id: "after", booked_at },
  ]);
  assert.deepEqual(saved, ["before", "after"]);
  assert.equal(result?.stored, 2);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(JSON.stringify(warn.mock.calls[0].arguments), /missing/);
});

test("Challenge and AILG confirmations are mutually exclusive and preserve appointment fields", () => {
  const live = confirmation.replace("/challenge", "/ailg-live");
  assert.equal(liveConfirmation(confirmation), null);
  for (const invalid of [live, {}, null, confirmation + "/extra", confirmation + "/../challenge",
    confirmation.replace(".com/", ".com.evil.com/"), confirmation.replace("https:", "http:"), "javascript:alert(1)"]) {
    assert.equal(confirmationUrl(invalid), null);
  }
  assert.equal(confirmationUrl(confirmation + "?previewId=123&utm_term=d1&rid=private&utm_source=evil.com#skip", "d2"),
    confirmation + "?previewId=123&utm_campaign=challenge&utm_term=d2");
});
