import assert from "node:assert/strict";
import test from "node:test";
import { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig } from "next/experimental/testing/server.js";
import nextConfig from "../../next.config.ts";
import { config, proxy } from "../proxy.ts";

const join = "join.bookmoreshowings.com";
const classroom = ["bestonlineclassroom.com", "www.bestonlineclassroom.com", "watch.bookmoreshowings.com"];

function request(host: string, path: string, method = "GET") {
  const url = "https://localhost" + path;
  const headers = { host };
  if (unstable_doesMiddlewareMatch({ config, url, headers })) {
    return proxy(new Request(url, { headers, method }));
  }
}

test("join host denies the classroom and APIs before rendering", () => {
  for (const host of [join, join.toUpperCase() + ":443", join + "."]) {
    for (const path of ["/admin", "/admin/team", "/mod", "/mod/ailg-r", "/login", "/login/verify", "/api",
      "/api/register", "/api/bookings", "/j/abcdefghjkmn", "/w/ailg-r", "/replay/abcdefghjkmn", "/book",
      "/book/other", "/book/challenge/more", "/book/ailg-live/more", "/_next/image?url=/admin", "/anything", "/fast-start-bms-logo.png"]) {
      assert.equal(request(host, path)?.status, 404, host + path);
    }
    for (const path of ["/", "/abcdefghjkmn", "/book/ailg-live", "/book/challenge", "/api/register"]) {
      assert.equal(request(host, path, "POST")?.status, 404);
    }
  }
});

test("join host passes only the landing page, personal link, booking page and their assets", () => {
  for (const path of ["/", "/abcdefghjkmn", "/book/ailg-live?utm_content=qr", "/book/challenge?utm_term=d2", "/_next/static/chunks/app.js", "/icon.png"]) {
    assert.equal(request(join, path), undefined);
    assert.equal(request(join, path, "HEAD"), undefined);
  }
});

test("AILG-R on both classroom hosts bypasses the proxy entirely", () => {
  for (const host of classroom) {
    for (const path of ["/", "/j/abcdefghjkmn", "/join?k=abcdefghjkmn", "/w/ailg-r", "/login", "/admin", "/mod", "/api/register"]) {
      assert.equal(unstable_doesMiddlewareMatch({ config, url: "https://localhost" + path, headers: { host } }), false);
    }
  }
});

test("desk aliases redirect only off the join host", async () => {
  for (const host of [join, ...classroom]) {
    for (const path of ["/desk", "/moderator", "/moderate"]) {
      const result = await unstable_getResponseFromNextConfig({ nextConfig, url: "https://" + host + path, headers: { host } });
      if (host === join) {
        assert.equal(result.headers.get("location"), null);
        assert.equal(request(host, path)?.status, 404);
      } else {
        assert.equal(result.status, 307);
        assert.equal(new URL(result.headers.get("location")!).pathname, "/mod");
      }
    }
  }
});
