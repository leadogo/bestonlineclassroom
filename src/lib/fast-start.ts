// The AI Appointment Fast-Start delivery (MAR-5, William Dec 7: "Email with direct links", no Skool). A buyer's access is
// a token signed here (HMAC of the Whop payment id with FAST_START_SECRET), checked only here: the site's buyer page
// forwards it to POST /api/fast-start/access, so the secret never leaves the classroom. A refund ends access because
// the check reads the purchase row every time. Pure and tested; the routes hold the database.
import { createHmac, timingSafeEqual } from "node:crypto";

/** The email's link opens this route, which keeps the token in an httpOnly cookie and redirects to /fast-start, so the
 * token never sits in a page URL that the site's trackers (Meta pixel, Hyros, Clarity, PostHog) see. */
export const FAST_START_PAGE = "https://thefuturerealestateagent.com/fast-start/open";
/** The recording of the buyer's own live workshop goes out this long after their session ends (William). */
export const RECORDING_DELAY_MS = 3 * 60 * 60 * 1000;
/** The Book More Showings logo at the top of both emails (the same image as the Script Vault PDF's). */
export const EMAIL_LOGO_URL = "https://www.bestonlineclassroom.com/fast-start-bms-logo.png";
const PAYMENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
// Registrants often type their full name in the first-name box ("William Kabrall"); the email greets the first word.
const greet = (firstName: string) => firstName.trim().split(/\s+/)[0] || "there";

const sign = (paymentId: string, secret: string) => createHmac("sha256", secret).update(`fast-start:v1:${paymentId}`).digest("base64url").slice(0, 32);

/** `<payment id>.<signature>`: 192 bits of HMAC, so a token can't be guessed or made for another payment. */
export function accessToken(paymentId: string, secret: string): string {
  if (!secret) throw new Error("FAST_START_SECRET is not set");
  return `${paymentId}.${sign(paymentId, secret)}`;
}

/** The payment id a token was signed for, or null (malformed, forged, or no secret). */
export function verifyAccessToken(token: unknown, secret: string): string | null {
  if (!secret || typeof token !== "string" || token.length > 300) return null;
  const dot = token.lastIndexOf(".");
  const paymentId = token.slice(0, dot);
  if (dot < 1 || !PAYMENT_ID.test(paymentId)) return null;
  const given = Buffer.from(token.slice(dot + 1));
  const want = Buffer.from(sign(paymentId, secret));
  return given.length === want.length && timingSafeEqual(given, want) ? paymentId : null;
}

export const fastStartUrl = (token: string) => `${FAST_START_PAGE}?${new URLSearchParams({ t: token })}`;

/** When the buyer's workshop recording is theirs: their session's end plus three hours. */
export const recordingAvailableAt = (sessionEnd: Date) => new Date(sessionEnd.getTime() + RECORDING_DELAY_MS);

/** The recording email's state for one buyer: not yet (their session + 3h is ahead), due, or due with no video uploaded. */
export function recordingState(availableAt: Date | null, videoUrl: string | null, now: Date): "waiting" | "due" | "no-video" {
  if (!availableAt || availableAt.getTime() > now.getTime()) return "waiting";
  return videoUrl ? "due" : "no-video";
}

/** The welcome email (William, Dec 7): one private page with the four items; the recording follows ~3h after their session. */
export function fastStartWelcome(firstName: string, pageUrl: string): { subject: string; text: string } {
  const name = greet(firstName);
  return {
    subject: "You're in: The AI Appointment Fast-Start",
    text: [
      `Hi ${name},`,
      "You're in. Thanks for grabbing The AI Appointment Fast-Start.",
      `Everything is on your private page:\n${pageUrl}`,
      [
        "Here's what's inside:",
        "1. Your Lifetime Workshop Recording: the recording of your live workshop arrives by email about 3 hours after your session ends, as a direct link to download the video. It shows up on your page then too.",
        "2. The Katherine Call Script Vault (PDF to download)",
        "3. AI For Realtors 2027, my two-hour training (watch it on your page)",
        "4. Your Dial Calculator (make your own copy, then put in your goal)",
      ].join("\n"),
      "Keep this email. The link is just for you.",
      "Questions? Just reply to this email. A real person on my team reads every one.",
      "William Kabrall",
    ].join("\n\n"),
  };
}

/** The recording email, sent once ~3h after the buyer's session ends. */
export function fastStartRecording(firstName: string, videoUrl: string, pageUrl: string): { subject: string; text: string } {
  const name = greet(firstName);
  return {
    subject: "Your workshop recording is ready",
    text: [
      `Hi ${name},`,
      "Here's the recording of your workshop, as promised with The AI Appointment Fast-Start.",
      `Download the video:\n${videoUrl}`,
      `It's also on your private page, with everything else:\n${pageUrl}`,
      "Questions? Just reply to this email.",
      "William Kabrall",
    ].join("\n\n"),
  };
}

/** The buyer page's items, from the environment; a missing link shows as "on its way" on the page. */
export function fastStartItems(env: Record<string, string | undefined>): { pdf: string | null; aiTraining: string | null; calculator: string | null } {
  const url = (v: string | undefined) => (v && /^https:\/\//.test(v) ? v : null);
  return { pdf: url(env.FAST_START_PDF_URL), aiTraining: url(env.FAST_START_AI_TRAINING_URL), calculator: url(env.VIP_PLANNER_URL) };
}

/** On only when William switched the email on and the signing secret is set. */
export const fastStartOn = (env: Record<string, string | undefined>) => env.VIP_WELCOME_ON === "1" && Boolean(env.FAST_START_SECRET);

/** An email's HTML: the logo, then the text's paragraphs (already HTML). */
export const withLogo = (html: string) =>
  `<p style="margin:0 0 20px"><img src="${EMAIL_LOGO_URL}" width="96" height="59" alt="Book More Showings" style="display:block;border:0"></p>${html}`;
