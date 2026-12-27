// Run with a local production build in review mode: node scripts/test-ailg-booking.mts [port]
// The browser can only fetch the local document and its assets. All review destinations are intercepted.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const local = "http://127.0.0.1:" + Number(process.argv[2] || 3000);
const host = "join.bookmoreshowings.com";
const booking = "https://" + host + "/book/ailg-live";
const training = "https://thefuturerealestateagent.com/live-training";
const after = "https://bookmoreshowings.com/call-confirmed/ailg-live";
const destinations = [training, training + "/kit", training + "/confirmed", booking, after, "https://bookmoreshowings.com/before-your-call/ailg-live"];
const browser = await chromium.launch({ channel: "chrome" });
try {
  const api = await browser.newContext();
  for (const path of ["/fast-start-bms-logo.png", "/_next/image?url=/icon.png&w=64&q=75", "/api/register", "/api/bookings"]) {
    const response = await api.request.get(local + path, { headers: { host }, maxRedirects: 0 });
    assert.equal(response.status(), 404, path);
    assert.equal(await response.text(), "Not Found");
  }
  const post = await api.request.post(local + "/book/ailg-live", { headers: { host }, maxRedirects: 0 });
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
        if (req.isNavigationRequest() && req.frame() === page.mainFrame() && destinations.includes(req.url())) {
          visits.push(req.url());
          // Chromium can fetch a default favicon outside route interception on a mock destination.
          return route.fulfill({ contentType: "text/html", body: '<link rel="icon" href="data:,">Next page' });
        }
        if (url.host === host && (req.url().startsWith(booking + "?") || url.pathname.startsWith("/_next/static/") ||
          ["/favicon.ico", "/icon.png", "/apple-icon.png"].includes(url.pathname)) && !req.url().includes("PrivateTest")) {
          const response = await page.request.get(local + url.pathname + url.search, { headers: { host }, maxRedirects: 0 });
          if (!response.ok()) errors.push(url.pathname + " HTTP " + response.status());
          return route.fulfill({ response });
        }
      }
      errors.push("Unexpected " + req.method() + " " + url.origin);
      await route.abort();
    });

    const preview = booking + "?live=1&preview=0&rid=abcdefghjkmn&utm_content=text";
    for (const [index, destination] of [...destinations, after, after].entries()) {
      await page.goto(preview, { waitUntil: "networkidle" });
      assert.equal(await page.locator("nav a").count(), destinations.length);
      assert.ok(await page.getByText("Review mode: nothing is sent").isVisible());
      assert.equal(await page.locator("iframe, form, input[name], :required, [href*='iclosed.io']").count(), 0);
      assert.match(await page.locator("meta[name=robots]").getAttribute("content") ?? "", /noindex/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      if (index === 0) {
        const details = page.getByRole("region", { name: "About the call" });
        assert.match(await details.innerText(), /book, show up and join/);
        assert.equal(await details.getByRole("listitem").count(), 3);
        assert.ok(await page.locator("nav a").evaluateAll(links => links.every(link => link.getBoundingClientRect().height >= 44)));
        const bookingBox = await page.locator("main section").first().boundingBox();
        const copyBox = await details.boundingBox();
        assert.ok(bookingBox && copyBox);
        if (width < 768) assert.ok(bookingBox.y + bookingBox.height <= copyBox.y);
        else assert.ok(bookingBox.x + bookingBox.width <= copyBox.x && bookingBox.y === copyBox.y);
      }
      if (index === 0 && process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/review-" + width + ".png", fullPage: true });
      if (index === destinations.length + 1) {
        await page.getByLabel("Day").selectOption({ index: 1 });
        await page.getByLabel("Time (ET)").selectOption({ index: 2 });
        for (const input of await page.locator("input").all()) await input.fill("PrivateTest");
        assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length + document.cookie.length), 0);
      }
      const link = index < destinations.length ? page.locator("nav a").nth(index) : page.getByRole("link", { name: "Book my call" });
      await link.click();
      await page.waitForURL(destination);
      assert.equal(visits.at(-1), destination);
    }
    assert.deepEqual(visits, [...destinations, after, after]);
    assert.deepEqual(errors, []);
    await page.close();
    console.log(width, "review navigation passed with zero outside writes and a clean console");
  }
} finally {
  await browser.close();
}
