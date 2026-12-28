import { createHmac, timingSafeEqual } from "node:crypto";
import { MAX_BODY, escapeMrkdwn } from "./chat.ts";
import { autoGhostReason, checkMessage, cleanName } from "./chat-filter.ts";
import { db } from "./db.ts";
import { decide, isAsideToAttendee } from "./kaitlyn.ts";
import { postOnce, recall, signingKey, type Env } from "./recall.ts";
import { UUID_RE } from "./registrants.ts";
import { CHAT_CHANNEL, postNotice } from "./slack.ts";
import { zoomAnswer } from "./zoom-answer.ts";
import { bot, staff } from "./zoom-chat.ts";

const response = (status = 204) => new Response(null, { status });
const limit = 64 * 1024;

async function verify(request: Request, env: Env) {
  const key = signingKey(env);
  if (!key) return response(503);
  const id = request.headers.get("webhook-id") ?? "";
  const time = request.headers.get("webhook-timestamp") ?? "";
  const signatures = request.headers.get("webhook-signature") ?? "";
  if (!/^[\w-]{1,200}$/.test(id) || !/^\d{10}$/.test(time) || Math.abs(Date.now()/1000 - +time) > 300
    || !signatures || !request.body) return response(401);
  if (Number(request.headers.get("content-length")) > limit) return response(413);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); return response(413); }
    chunks.push(value);
  }
  const raw = Buffer.concat(chunks);
  const expected = createHmac("sha256", key).update(id + "." + time + ".").update(raw).digest();
  if (!signatures.split(" ").some(sig => /^v1,[a-zA-Z0-9+/]{43}=$/.test(sig)
    && timingSafeEqual(expected, Buffer.from(sig.slice(3), "base64")))) return response(401);
  try { return { id, payload: JSON.parse(raw.toString()) }; } catch { return response(400); }
}

export async function recallChat(request: Request, env: Env = process.env, connect = db, send = fetch,
  notify = postNotice, classify = decide) {
  const signed = await verify(request, env);
  if (signed instanceof Response) return signed;
  const event = signed.payload;
  const id = event?.data?.bot?.id;
  const item = event?.data?.data, person = item?.participant;
  if (event?.event !== "participant_events.chat_message" || typeof id !== "string" || !UUID_RE.test(id)
    || item?.data?.to !== "everyone" || typeof item.data.text !== "string"
    || !Number.isSafeInteger(person?.id) || person.is_host || person.is_bot || person.is_self
    || typeof person.name !== "string" || staff.test(person.name) || bot.test(person.name)
    || /\b(?:jeremy|katherine)\b/i.test(person.name)) return response();
  const first = cleanName(person.name.trim().match(/^[\p{L}][\p{L}'’-]*/u)?.[0] ?? "");
  const question = item.data.text.trim();
  if (!first || !question || question.length > MAX_BODY || !checkMessage(question).ok
    || autoGhostReason(question) || isAsideToAttendee(question)) return response();
  // Some payload versions omit the participant event id. Recall signs a stable delivery id on retries.
  const eventId = item.id ?? item.data.id ?? signed.id;
  const message = Number.isSafeInteger(eventId) ? String(eventId) : eventId;
  if (typeof message !== "string" || !/^[\w-]{1,200}$/.test(message)) return response();
  const store = connect();
  // Both namespaces verify the signature and require the signed bot ID to
  // belong to a current room. A query parameter alone grants no access.
  const vip = new URL(request.url).searchParams.get("vip") === "1";
  const args = { p_bot: id, p_message: message };
  const claim = await store.rpc(vip ? "vip_claim_kaitlyn_message" : "claim_kaitlyn_message", { ...args, p_participant: person.id });
  if (claim.error) return response(503);
  if (!claim.data) return response();

  const retryDesk = claim.data.startsWith("desk:");
  const room = retryDesk ? claim.data.slice(5) : claim.data;
  const answer = retryDesk ? "desk" : await zoomAnswer(store, question, classify).catch(() => "desk");
  if (!answer) return response();
  if (answer !== "desk") {
    const slot = await store.rpc(vip ? "vip_reserve_kaitlyn_reply" : "reserve_kaitlyn_reply", args);
    if (!slot.error && !slot.data) return response();
    if (slot.data) {
      try {
        await postOnce(store, recall(env, send), id, "reply:" + message, answer, vip);
        return response();
      } catch { /* An ambiguous Zoom post is never retried. Ask the desk to check. */ }
    }
  }
  const threadTs = env.KAITLYN_ZOOM_DESK_TS;
  const line = escapeMrkdwn(first + " asked “" + question.replace(/\s+/g, " ") + "”");
  const sent = threadTs && /^\d+\.\d+$/.test(threadTs) && await notify(CHAT_CHANNEL, {
    kind: "alert", headline: `Kaitlyn needs help in ${room}`,
    ...(line.length <= 390 ? { note: line } : { note: first + " asked a question", detail: [line] }),
  }, { threadTs });
  if (!sent || !sent.ok) {
    // Keep the original timestamp in the rolling window even during a desk outage.
    await store.from(vip ? "vip_zoom_messages" : "kaitlyn_zoom_messages").update({ desk_retry: true })
      .eq("bot_id", id).eq("message_id", message).is("reserved_at", null);
    return response(503);
  }
  return response();
}
