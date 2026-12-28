import { CHALLENGE, KAI_LIVE, type LiveSlug } from "./live-events.ts";

type Env = Record<string, string | undefined>;

function checkoutUrl(raw?: string) {
  if (!raw || !/^https:\/\/[^/]/i.test(raw) || /[\s\\]|ailg/i.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  if (url.username || url.password || /\/book(?:\/|$)/i.test(url.pathname)) return null;
  return url.href;
}

export function pitchTag(event: LiveSlug, env: Env) {
  if (event === KAI_LIVE) return env.KAI_PITCH_TAG === "kail_pitch" ? env.KAI_PITCH_TAG : null;
  return env.AILG_L_PITCH_TAG === "ailg-l_pitch" ? env.AILG_L_PITCH_TAG : null;
}

// Only public presentation data crosses the server/client boundary. During the
// AC pause a confirmed Katherine pitch can post in Zoom without tagging anyone.
export function controlPitch(event: LiveSlug, env: Env) {
  if (event === CHALLENGE) return { title: "2-Day Challenge", label: "", noun: "", link: null, chatOnly: true };
  if (event === KAI_LIVE) return {
    title: "Katherine AI Live", label: "Send checkout link", noun: "Checkout",
    link: checkoutUrl(env.KAI_CHECKOUT_URL), chatOnly: !pitchTag(event, env),
  };
  return {
    title: "AILG Live", label: "Send booking link", noun: "Booking",
    link: "https://join.bookmoreshowings.com/book/ailg-live?utm_content=chat", chatOnly: false,
  };
}

export function joinField(event: LiveSlug, env: Env) {
  if (event !== KAI_LIVE) return "89";
  const id = env.KAI_JOIN_FIELD_ID;
  return id && /^[1-9]\d*$/.test(id) && !/^(8[789]|9[0-4])$/.test(id) ? id : null;
}

export function pitchMessage(event: LiveSlug, env: Env) {
  const { link } = controlPitch(event, env);
  if (!link) return null;
  return (event === KAI_LIVE ? "Here’s the Katherine AI checkout link: " : "Here’s the link to book your call: ") + link;
}
