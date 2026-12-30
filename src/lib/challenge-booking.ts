import { withQuery } from "./params.ts";
import { TOKEN_RE, UUID_RE } from "./registrants.ts";

const event = "https://app.iclosed.io/e/leadogo/book-more-showings-private-community-demo";
type Params = Record<string, string | string[] | undefined>;

// The directory labels each session. Before the first sync the seeded pair
// is Monday and Tuesday Eastern, as in challenge_pair (075).
export function challengeSessionDay(date: string, session?: unknown) {
  if (session === "d1" || session === "d2") return session;
  const weekday = new Date(date + "T00:00:00Z").getUTCDay();
  return weekday === 1 ? "d1" : weekday === 2 ? "d2" : null;
}

export function challengeDay(date: string, session?: unknown): "d1" | "d2" {
  // Preserve the booking default for an unknown weekday. Attendance needs a known day.
  return challengeSessionDay(date, session) ?? "d1";
}

export function bookingUrl({ utm_content, utm_term, rid, token }: Params) {
  const registration = rid ?? token;
  return withQuery(event, {
    utm_campaign: "challenge",
    // Undated links are matched to a session by booked_at during import.
    utm_term: utm_term === "d1" || utm_term === "d2" ? utm_term : undefined,
    utm_content: typeof utm_content === "string" && ["text", "chat", "qr", "email"].includes(utm_content) ? utm_content : undefined,
    rid: typeof registration === "string" && (TOKEN_RE.test(registration) || UUID_RE.test(registration)) ? registration : undefined,
  });
}
