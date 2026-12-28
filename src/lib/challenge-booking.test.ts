import assert from "node:assert/strict";
import test from "node:test";
import { bookingUrl, challengeDay } from "./challenge-booking.ts";
import { confirmation, confirmationUrl } from "./challenge-confirmation.ts";
import { confirmationUrl as liveConfirmation } from "./ailg-confirmation.ts";

const event = "https://app.iclosed.io/e/leadogo/book-more-showings-private-community-demo";
test("Challenge fixes the event and campaign, preserves the session day and accepts only safe tracking", () => {
  for (const [term, date] of [["d1", "2027-01-12"], ["d2", "2027-01-13"]]) {
    const now = new Date(date + "T01:15:00Z");
    const expected = event + "?utm_campaign=challenge&utm_term=" + term;
    assert.equal(bookingUrl({}, now), expected);
    for (const rid of ["abcdefghjkmn", "12345678-1234-4321-8123-123456789012"]) {
      assert.equal(bookingUrl({ rid, utm_term: term, utm_content: "chat", utm_campaign: "ailg-live" }), expected + "&utm_content=chat&rid=" + rid);
    }
    for (const bad of ["bad&key=1", "https://other.invalid", ["d1", "d2"], "me@example.org"]) {
      assert.equal(bookingUrl({ url: bad, rid: bad, utm_campaign: bad, utm_content: bad, utm_term: bad }, now), expected);
    }
  }
  assert.equal(challengeDay("2027-01-11", "d2"), "d2");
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
