// A trusted synthetic admin, a loopback Supabase fixture and a production build.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createHmac } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const base = "http://127.0.0.1:35487", local = "http://127.0.0.1:35488";
const admin = { id: "11111111-2222-3333-4444-555555555555", email: "admin@example.invalid", role: "admin", display_name: "Demo admin" };
const device = "a".repeat(32);
const session = { access_token: "fixture", refresh_token: "fixture", expires_at: 2100000000, user: admin };
const cookies = [
  { name: "sb-127-auth-token", value: "base64-" + Buffer.from(JSON.stringify(session)).toString("base64url"), url: local },
  { name: "bc_device", value: device + "." + createHmac("sha256", "fixture").update(device).digest("hex").slice(0,32), url: local },
];
let present, ended, challengeDay;
const fixture = createServer((req, res) => {
  const u = new URL(req.url, local), name = u.pathname.split("/").pop();
  res.setHeader("Content-Type", "application/json");
  const send = body => res.end(JSON.stringify(body));
  if (name === "user") return send(admin);
  if (name === "team_members") return send([admin]);
  if (name === "trusted_devices") return send([{ device_id: device }]);
  assert.equal(req.method, "GET");
  if (Number(u.searchParams.get("offset"))) return send([]);
  if (name === "challenge_vip") {
    assert.equal(u.searchParams.get("refunded_at"), "is.null");
    assert.equal(u.searchParams.get("day2"), "eq.2027-01-12");
    assert.equal(u.searchParams.get("select"), "buyer");
    return send([{ buyer: "VIP Fixture" }]);
  }
  if (name === "live_sessions") return send([{ event_id: "live", session_date: challengeDay ? "2027-01-1" + challengeDay : "2027-01-05", status: "On",
    session: challengeDay ? "d" + challengeDay : null,
    starts_at: new Date(Date.now() - 10800000), ends_at: new Date(Date.now() + (ended ? -7200000 : 3600000)),
    kaitlyn_bot_id: admin.id, kaitlyn_present: present, kaitlyn_checked_at: new Date() }]);
  if (name === "kaitlyn_zoom_posts") return send([{ posted_at: new Date(), message: "Yes, registrants get it by email tomorrow morning." }]);
  return send([]);
});
fixture.listen(35487, "127.0.0.1");
await once(fixture, "listening");
const browser = await chromium.launch({ channel: "chrome" });
const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", "35488"], {
  stdio: "inherit", env: { PATH: process.env.PATH, DEVICE_SECRET: "fixture", NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: base, SUPABASE_URL: base, NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "fixture",
    RECALL_API_KEY: "fixture", live_sends_enabled: "1" },
});
const exit = once(server, "exit");
try {
  for (let i = 0; i < 100; i++) {
    if (server.exitCode !== null) throw Error("Server failed");
    if (await fetch(local + "/api/cron/kaitlyn-zoom").catch(() => null)) break;
    await delay(100);
  }
  for (const width of [390, 1366]) {
    const page = await browser.newPage({ viewport: { width, height: 844 }, serviceWorkers: "block" });
    await page.route("**/*", r => r.request().url().startsWith(local + "/") ? r.continue() : r.abort());
    await page.context().addCookies(cookies);
    for (const [state, label, color] of [[true,"in room","emerald"], [false,"not in room","red"], [null,"status unknown","muted"], ["ended"]]) {
      ended = state === "ended";
      present = state;
      await page.goto(local + "/admin/live/ailg-l?date=2027-01-05", { waitUntil: "networkidle" });
      assert.match(await page.locator("body").innerText(), /registrants get it by email tomorrow morning/);
      if (!ended) assert.match(await page.getByText("Kaitlyn " + label, { exact: true }).getAttribute("class"), new RegExp(color));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/" + width + "-" + state + ".png", fullPage: true });
    }
    ended = false;
    present = true;
    for (challengeDay of [1, 2]) {
      await page.goto(local + "/admin/live/challenge?date=2027-01-1" + challengeDay, { waitUntil: "networkidle" });
      const button = page.getByRole("button", { name: "Send booking link · Zoom only" });
      assert.equal(await page.getByRole("heading", { name: "AI Realtor Challenge" }).count(), 1);
      assert.equal(await page.getByText(/VIP Fixture/).count(), challengeDay === 2 ? 1 : 0);
      assert.equal(await page.locator("input[readonly]").inputValue(), "https://join.bookmoreshowings.com/book/challenge?utm_content=chat&utm_term=d" + challengeDay);
      const message = new Promise(resolve => page.once("dialog", async dialog => {
        resolve(dialog.message());
        await dialog.dismiss(); // no provider call
      }));
      await button.click({ timeout: 3000 });
      assert.equal(await message, "Post to everyone in Zoom chat?\n\nHere’s the link to book your call: https://join.bookmoreshowings.com/book/challenge?utm_content=chat&utm_term=d" + challengeDay);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      if (process.env.SHOTS) await page.screenshot({ path: process.env.SHOTS + "/desk-" + width + "-d" + challengeDay + ".png", fullPage: true });
    }
    challengeDay = null;
    await page.close();
  }
} finally {
  server.kill();
  await exit;
  await browser.close();
  fixture.close();
}
