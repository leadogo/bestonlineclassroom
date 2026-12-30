// Check the live widget with an intercepted iClosed origin and no external traffic.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const local = "http://127.0.0.1:" + Number(process.argv[2] || 3000);
const host = "join.bookmoreshowings.com";
const challenge = process.argv[3] === "challenge";
const path = challenge ? "challenge" : "ailg-live";
const booking = "https://" + host + "/book/" + path;
const confirmation = "https://bookmoreshowings.com/call-confirmed/" + path;
const after = confirmation + (challenge ? "?utm_campaign=challenge&utm_term=d2" : "");
const calendar = challenge ? "book-more-showings-private-community-demo" : "book-more-showings-ai-private-community-access";
const browser = await chromium.launch({ channel: "chrome" });
try {
  const api = await browser.newContext();
  for (const path of ["/fast-start-bms-logo.png", "/_next/image?url=/icon.png&w=64&q=75", "/api/register", "/api/bookings"]) {
    const response = await api.request.get(local + path, { headers: { host }, maxRedirects: 0 });
    assert.equal(response.status(), 404, path);
    assert.equal(await response.text(), "Not Found");
  }
  const post = await api.request.post(local + "/book/" + path, { headers: { host }, maxRedirects: 0 });
  assert.equal(post.status(), 404);
  assert.equal(await post.text(), "Not Found");
  await api.close();

  for (const [width, height] of [[390, 844], [1366, 840]]) {
    const page = await browser.newPage({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500, serviceWorkers: "block" });
    const errors: string[] = [];
    const visits: string[] = [];
    page.on("console", message => {
      if (["warning", "error"].includes(message.type()) || message.text().includes("PrivateTest")) {
        const source = message.location().url;
        const path = source && URL.canParse(source) ? new URL(source).pathname : "page";
        errors.push(path + " " + message.text());
      }
    });
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const req = route.request();
      const url = new URL(req.url());
      if (req.method() === "GET" && !req.postData()) {
        if (req.isNavigationRequest() && req.frame() === page.mainFrame() && req.url() === after) {
          visits.push(req.url());
          return route.fulfill({ contentType: "text/html", body: '<link rel="icon" href="data:,">Confirmed' });
        }
        if (req.isNavigationRequest() && url.origin === "https://app.iclosed.io" &&
          url.pathname === "/e/leadogo/" + calendar) {
          visits.push(req.url());
          return route.fulfill({ contentType: "text/html", body: "<p>Fixture calendar</p>" });
        }
        if (url.host === host && (req.url().startsWith(booking + "?") || url.pathname.startsWith("/_next/static/") ||
          ["/favicon.ico", "/icon.png", "/apple-icon.png"].includes(url.pathname))) {
          const response = await page.request.get(local + url.pathname + url.search, { headers: { host }, maxRedirects: 0 });
          if (!response.ok()) errors.push(url.pathname + " HTTP " + response.status());
          return route.fulfill({ response });
        }
      }
      errors.push("Unexpected " + req.method() + " " + url.origin);
      await route.abort();
    });

    await page.goto(booking + "?rid=abcdefghjkmn&utm_content=text&utm_term=d2&other=PrivateTest", { waitUntil: "networkidle" });
    assert.equal(await page.locator("nav a, form").count(), 0);
    assert.equal(await page.getByText("Review mode: nothing is sent").count(), 0);
    assert.match(await page.locator("meta[name=robots]").getAttribute("content") ?? "", /noindex/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    const details = page.getByRole("region", { name: "About the call" });
    assert.match(await details.innerText(), challenge ? /Challenge follow-up/ : /book, show up and join/);
    assert.equal(await details.getByRole("listitem").count(), 3);
    const frame = page.locator("iframe");
    const bookingBox = await frame.boundingBox();
    const copyBox = await details.boundingBox();
    assert.ok(bookingBox && copyBox);
    if (width < 768) assert.ok(bookingBox.y + bookingBox.height <= copyBox.y);
    else assert.ok(bookingBox.x + bookingBox.width <= copyBox.x);
    const link = await page.getByRole("link", { name: "Open booking calendar" }).getAttribute("href");
    assert.ok(link && !link.includes("PrivateTest"));
    assert.equal(new URL(link).searchParams.get("rid"), "abcdefghjkmn");
    if (challenge) {
      assert.equal(await page.title(), "Book a call | AI Realtor Challenge");
      assert.equal(await page.locator("h1").innerText(), "Book your AI Realtor Challenge call");
      assert.equal(new URL(link).searchParams.get("utm_campaign"), "challenge");
      assert.equal(new URL(link).searchParams.get("utm_term"), "d2");
      await page.evaluate(url => window.postMessage({ type: "openInParentTab", url }, "*"), confirmation);
    }
    assert.equal(await frame.getAttribute("referrerpolicy"), "no-referrer");
    assert.deepEqual(visits, [link + "&embedType=inline"]);
    if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/booking-" + path + "-" + width + ".png", fullPage: true });
    const widget = page.frameLocator("iframe").locator("body");
    const open = (url: string) => widget.evaluate((_, url) =>
      window.parent.postMessage({ type: "openInParentTab", url }, "https://join.bookmoreshowings.com"), url);
    await open("https://untrusted.invalid");
    if (challenge) await open(confirmation.replace("/challenge", "/ailg-live"));
    await open(confirmation);
    await page.waitForURL(after);
    assert.deepEqual(visits, [link + "&embedType=inline", after]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "booking and confirmation passed with zero outside writes and a clean console");
  }
} finally {
  await browser.close();
}
