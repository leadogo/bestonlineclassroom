import { parseTimestamp, type SimulatedRow } from "./csv.ts";

export const staff = /\b(?:sagar|dasaur|william|kabrall|akash|kevin|kaitlyn|bms|book\s*more\s*showings|host|co-host|moderator|team)\b/i;
export const bot = /\b(?:read[. ]?ai|fireflies|otter|fathom|tl;dv|notetaker|note[- ]?taker|meeting notes|ai companion|bot)\b/i;
const link = /(?:[a-z]+:\/\/|www\.|\b[\w-]+\.[a-z]{2,}\b|@\w+)/i;
const price = /\p{Sc}|\b(?:usd|cad|dollars?|bucks|cents|price|pricing)\b|\b\d+[.,]\d{2}\b|\b\d+(?:[.,]\d+)?\s*(?:k\b|\/\s*(?:mo|yr|month|year)|per month)|\b\d[\d,. ]*\d{2}\b(?!%)/iu;

// Zoom wraps messages (including quoted replies and payment links) over physical lines.
// Filter the entire message before taking a display name or building the attendee list.
export function parseZoomChat(text: string, trimSeconds: number, duration = Infinity) {
  if (!Number.isInteger(trimSeconds) || trimSeconds < 0) throw new Error("Invalid Zoom trim");
  const messages: SimulatedRow[] = [];
  for (const line of text.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    const m = /^(\d{1,3}:[0-5]\d:[0-5]\d)\t([^\t]+)\t(.*)$/.exec(line);
    if (m) {
      messages.push({ offset_seconds: parseTimestamp(m[1])! - trimSeconds, name: m[2].trim().replace(/:$/, "").trim(), body: m[3] });
    } else if (messages.length) {
      messages[messages.length - 1].body += "\n" + line;
    }
  }
  const dropped = { before: 0, after: 0, team: 0, bot: 0, link: 0, price: 0, slots: 0, checkout: 0, transaction: 0, other: 0 };
  const rows: SimulatedRow[] = [];
  for (const { offset_seconds, name, body } of messages) {
    const first = name.match(/^[\p{L}]+(?:[-'’][\p{L}]+)*/u)?.[0].replace(/[’']s$/i, "");
    const content = body.trim();
    if (bot.test(name)) dropped.bot++;
    else if (staff.test(name)) dropped.team++;
    else if (offset_seconds < 0) dropped.before++;
    else if (offset_seconds >= duration) dropped.after++;
    else if (link.test(content)) dropped.link++;
    else if (/\bslots?\b/i.test(content)) dropped.slots++;
    else if (/check[\s-]*out/i.test(content)) dropped.checkout++;
    else if (price.test(content)) dropped.price++;
    else if (/already bought|paid in full|payment.*error|confirmation email/i.test(content)) dropped.transaction++;
    else if (!first || !content || /^(?:iphone|ipad|zoom|coldwell|tampa)$/i.test(first) || /replying to|reacted to|\b(?:sagar|akash|2025)\b/i.test(content)) dropped.other++;
    else rows.push({ offset_seconds, name: first, body: content.replace(/\b[ck]atherine\b/gi, "Katherine") });
  }
  return { rows: rows.sort((a, b) => a.offset_seconds - b.offset_seconds), dropped };
}
