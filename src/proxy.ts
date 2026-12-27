import { TOKEN_RE } from "./lib/registrants.ts";

// Limit proxy execution to the branded host. Next's host matcher lowercases and strips the port.
export const config = {
  matcher: [{ source: "/:path*", has: [{ type: "host", value: "join\\.bookmoreshowings\\.com\\.?" }] }],
};

export function proxy(request: Request) {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" || request.method === "HEAD") {
    // Reserve the no-code landing page and personal link for MAR-38b.
    if (pathname === "/" || TOKEN_RE.test(pathname.slice(1)) || pathname === "/book/ailg-live") return;
    if (pathname.startsWith("/_next/static/") || ["/favicon.ico", "/icon.png", "/apple-icon.png"].includes(pathname)) return;
  }

  return new Response("Not Found", {
    status: 404,
    headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" },
  });
}
