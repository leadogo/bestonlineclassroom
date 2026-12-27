import { withQuery } from "./params.ts";
import { TOKEN_RE, UUID_RE } from "./registrants.ts";

// Single approved event. Neither the origin nor the path comes from request data.
const event = "https://app.iclosed.io/e/leadogo/book-more-showings-ai-private-community-access";

export function livePagesEnabled(env: Record<string, string | undefined> = process.env) {
  try {
    return env.AILGL_PAGES_ENABLED === "1";
  } catch {
    return false;
  }
}

type Params = Record<string, string | string[] | undefined>;

export function bookingUrl({ utm_campaign, utm_content, rid, token }: Params) {
  const registration = rid ?? token;
  return withQuery(event, {
    utm_campaign: typeof utm_campaign === "string" && /^[\w-]{1,100}$/.test(utm_campaign) ? utm_campaign : "ailg-live",
    utm_content: typeof utm_content === "string" && ["text", "chat", "qr", "email"].includes(utm_content) ? utm_content : undefined,
    rid: typeof registration === "string" && (TOKEN_RE.test(registration) || UUID_RE.test(registration)) ? registration : undefined,
  });
}
