import assert from "node:assert/strict";
import test from "node:test";
import { bookingUrl, livePagesEnabled } from "./ailg-booking.ts";
import { confirmation, confirmationUrl } from "./ailg-confirmation.ts";
import { ctaHref } from "./cta.ts";
import { joinUrl } from "./registrants.ts";

test("only an explicit server opt-in enables iClosed", () => {
  for (const value of [undefined, "", "0", "off", "true", " 1", "1 "]) {
    assert.equal(livePagesEnabled({ AILGL_PAGES_ENABLED: value }), false);
  }
  assert.equal(livePagesEnabled({ get AILGL_PAGES_ENABLED(): string { throw Error("unavailable"); } }), false);
  assert.equal(livePagesEnabled({ AILGL_PAGES_ENABLED: "1" }), true);
});

test("the live event is fixed and only booking attribution passes through", () => {
  const event = "https://app.iclosed.io/e/leadogo/book-more-showings-ai-private-community-access";
  assert.equal(bookingUrl({}), event + "?utm_campaign=ailg-live");
  for (const utm_content of ["chat", "qr", "text", "email"]) {
    const url = bookingUrl({ utm_campaign: "ailg-l", utm_content, token: "abcdefghjkmn", target: "https://example.org", email: "skip@example.org" });
    assert.equal(url, event + "?utm_campaign=ailg-l&utm_content=" + utm_content + "&rid=abcdefghjkmn");
  }
  const rid = "12345678-1234-4321-8123-123456789012";
  assert.equal(bookingUrl({ rid }), event + "?utm_campaign=ailg-live&rid=" + rid);
  for (const invalid of ["me@example.org", ["abcdefghjkmn", "other"], "https://example.org", "bad&key=1"]) {
    assert.equal(bookingUrl({ rid: invalid, utm_campaign: invalid, utm_content: invalid }), bookingUrl({}));
  }
});

test("only the exact live confirmation can replace the parent window", () => {
  const details = "?event_start_time=2027-01-06T16%3A30%3A00Z&timeZone=America%2FNew_York";
  for (const address of [confirmation, confirmation.replace("https://", "https://www.")]) {
    for (const slash of ["", "/"]) {
      assert.equal(confirmationUrl(address + slash), confirmation);
      assert.equal(confirmationUrl(address + slash + details), confirmation + details);
    }
  }
  for (const value of [null, {}, "bad", "javascript:alert(1)", confirmation + "/other", confirmation + "//",
    confirmation.replace(".com/", ".com:444/"), confirmation.replace("https://", "https://other."),
    confirmation.replace("/call-confirmed/", "/private/../call-confirmed/"), confirmation.replace(".com/", ".com.example.org/"),
    confirmation.replace("https:", "http:"), confirmation.replace("https://", "https://x@"), confirmation.replace("/ailg-live", "")]) {
    assert.equal(confirmationUrl(value), null);
  }
});

test("AILG-R still uses recorded entry and its existing prefilled CTA, independent of the live switch", () => {
  assert.equal(joinUrl("abcdefghjkmn", "https://watch.bookmoreshowings.com"), "https://watch.bookmoreshowings.com/j/abcdefghjkmn");
  const base = "https://aiforagentsmasterclass.com/join-community";
  assert.equal(ctaHref(base, { first_name: "Jo", phone: null, email: "jo@example.org", rid: "r1" }, { via: "room" }),
    base + "?via=room&iclosedName=Jo&iclosedEmail=jo%40example.org&rid=r1");
});
