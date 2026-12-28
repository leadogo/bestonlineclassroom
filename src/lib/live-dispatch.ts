import type { SupabaseClient } from "@supabase/supabase-js";
import { acApiWithStatus } from "./activecampaign.ts";
import { botReady, canPreview, canRemove, controlSession, trigger, inWindow, loadControl, type Confirmation, type Operation, type Recipient, type Result, type Send } from "./live-control.ts";
import { AILG_LIVE, CHALLENGE, KAI_LIVE, liveJoinUrl, type LiveSlug } from "./live-events.ts";
import { recall, postOnce } from "./recall.ts";
import { controlPitch, joinField, pitchMessage } from "./live-pitch.ts";
import { postLink } from "./zoom-desk.ts";
import { TOKEN_RE } from "./registrants.ts";
import { toE164 } from "./sms-opt-out.ts";

type Env = Record<string, string | undefined>;
type Claim = { id: string; ids: string[]; post_chat: boolean };
type Actor = { id: string; role: string };
type Chat = "off" | "posted" | "removed" | "failed";

export async function kaitlyn(bot: string | null, remove: boolean, env: Env, db: SupabaseClient, event: LiveSlug = AILG_LIVE, send = fetch): Promise<Chat> {
  if (!bot || !botReady(bot, env)) return "failed";
  const api = recall(env, send);
  if (remove) {
    await api.leave(bot);
    const saved = await db.from("live_sessions").update({ kaitlyn_stopped: true, kaitlyn_present: false })
      .eq("kaitlyn_bot_id", bot).select("event_id");
    return saved.data?.length ? "removed" : "failed";
  }
  const message = pitchMessage(event, env);
  if (!message) return "failed";
  await postOnce(db, api, bot, "pitch", message);
  return "posted";
}

// Only look up pre-provisioned MAR-43 triggers. Never create contacts, tags or
// automations. A duplicate tag (422) is not proof of a new send.
export async function tagSender(action: Send, env: Env, api = acApiWithStatus, signal?: AbortSignal, event: LiveSlug = AILG_LIVE) {
  const name = trigger(action, env, event);
  if (!name) throw Error("Missing live trigger");
  const { body: found } = await api<{ tags: { id: string; tag: string }[] }>("/tags?search=" + name, { signal });
  const tag = found?.tags.find(row => row.tag === name)?.id;
  if (!tag || !/^\d+$/.test(tag)) throw Error("Missing live trigger");
  return async (seat: Recipient, allowed: () => Promise<boolean>): Promise<Result> => {
    type Contact = { id: string; email: string; phone: string };
    const { body: list } = await api<{ contacts: Contact[] }>("/contacts?email=" + encodeURIComponent(seat.email), { signal });
    if (!list) return "error";
    const contact = list.contacts.length === 1 ? list.contacts[0] : null;
    if (!contact || !/^\d+$/.test(contact.id) || contact.email.toLowerCase() !== seat.email.toLowerCase()
      || toE164(contact.phone) !== seat.phone) return "skipped";
    if (action === "rejoin") {
      // The event's join field must still point to this seat after a later signup.
      const field = joinField(event, env);
      const { body: fields } = await api<{ fieldValues: { field: string; value: string }[] }>(`/contacts/${contact.id}/fieldValues?limit=100`, { signal });
      if (!fields) return "error";
      if (!TOKEN_RE.test(seat.token) || !fields.fieldValues.some(f => f.field === field && f.value === liveJoinUrl(seat.token))) return "skipped";
    }
    if (!await allowed()) return "skipped";
    const response = await api<{ contactTag: { id: string } }>("/contactTags", {
      method: "POST", signal, body: JSON.stringify({ contactTag: { contact: contact.id, tag } }),
    });
    if (response.status === 422) return "skipped";
    return response.body?.contactTag?.id ? "tagged" : "error";
  };
}

type Providers = { sender: typeof tagSender; bot: typeof kaitlyn; send?: typeof fetch };
const providers: Providers = { sender: tagSender, bot: kaitlyn };

async function finish(db: SupabaseClient, id: string, chat: Chat) {
  const result = await db.from("live_control_presses").update({ chat }).eq("id", id);
  if (result.error) console.error("[live-control] log update failed", { id });
}

export async function runPress(db: SupabaseClient, actor: Actor | null, event: string, date: string, op: Operation | "remove",
  confirmed: Confirmation | null, optOuts: () => Promise<Set<string>>, after: (work: () => Promise<void>) => void,
  env: Env = process.env, provider = providers, clock = () => new Date()) {
  const permitted = op === "remove" ? canRemove : canPreview;
  if (!actor || !date || !permitted(actor.role, event, date)) return "Access denied.";
  const now = clock();
  // Challenge has no AC audience. Recheck the confirmed message, session,
  // bot presence and live send switch via the same one-post Zoom desk path.
  if (event === CHALLENGE && op !== "remove") {
    if (op !== "booking") return "Individual sends are paused.";
    if (confirmed?.count !== 1) return "Confirm the Zoom message first.";
    return postLink(db, actor.role, event, date, "pitch", confirmed.scope, env, now, provider.send);
  }
  const action = op === "retryBooking" ? "booking" : op === "retryRejoin" ? "rejoin" : op;
  const chatOnly = action === "booking" && controlPitch(event, env).chatOnly;
  const claim = async (eventId: string, feed: string, seats: Recipient[], bot: string | null) => {
    const { data, error } = await db.rpc(event === KAI_LIVE ? "kai_claim_live_send" : "claim_live_send", {
      ...(event === KAI_LIVE ? { p_chat_only: chatOnly, p_bot: bot } : {}),
      p_retry: op !== action, p_count: action === "remove" ? 0 : confirmed?.count,
      p_event: eventId, p_day: date, p_actor: actor.id, p_action: action, p_feed: feed, p_ids: seats.map(s => s.id),
    });
    if (error) throw Error("Cannot reserve recipients");
    return data as Claim | null;
  };

  // The emergency stop never waits for a working attendance or messaging provider.
  if (action === "remove") {
    const session = await controlSession(db, date, now, event);
    if (!session || !inWindow(session, now) || !botReady(session.bot, env)) return "Kaitlyn is unavailable.";
    const reservation = event === CHALLENGE ? { id: null } : await claim(session.eventId, "bot", [], session.bot);
    if (!reservation) return "Check the session before removing Kaitlyn.";
    const outcome = await provider.bot(session.bot, true, env, db, event).catch(() => "failed" as const);
    if (reservation.id) await finish(db, reservation.id, outcome);
    return outcome === "removed" ? "Kaitlyn removal requested." : "Removal failed. Remove Kaitlyn in Zoom.";
  }
  if ((action !== "booking" && action !== "rejoin") || env.live_sends_enabled !== "1"
    || (action === "rejoin" && env.live_rejoin_enabled !== "1")) return "Sending is off.";
  if (!confirmed || !Number.isSafeInteger(confirmed.count) || confirmed.count < 1 || confirmed.count > 2147483647) return "Confirm the audience first.";
  if (chatOnly && op !== "booking") return "Individual sends are paused.";
  const fresh = await loadControl(db, date, optOuts, now, env, event);
  if (fresh?.view.disabled[action]) return fresh.view.disabled[action];
  if (!fresh?.view.keys || op === "remove" || fresh.view.keys[op].scope !== confirmed.scope) return "Feed changed. Review and confirm again.";
  const { session, targets, view } = fresh;
  // Never exceed the number the admin saw. Recheck membership on the server
  // and again under the session lock, without requiring identical lists.
  const candidates = targets[op].slice(0, confirmed.count);
  if (!candidates.length) return `Sent to 0 of ${confirmed.count}. No eligible recipients remain.`;
  const reservation = await claim(session.eventId, view.feed, candidates, session.bot);
  if (!reservation) return `Sent to 0 of ${confirmed.count}. No eligible recipients remain.`;
  const { id, ids, post_chat } = reservation;
  if (chatOnly) {
    if (!post_chat || ids.length) throw Error("Unexpected chat reservation");
    const chat = await provider.bot(session.bot, false, env, db, event).catch(() => "failed" as const);
    await finish(db, id, chat);
    return chat === "posted" ? "Posted in Zoom chat." : "Chat failed. Paste the link manually.";
  }
  const reserved = new Set(ids);
  const recipients = candidates.filter(s => reserved.has(s.id));

  after(async () => {
    const chat = post_chat && op === "booking" ? provider.bot(session.bot, false, env, db, event).catch(() => "failed" as const) : Promise.resolve("off" as const);
    const deadline = Math.min(+now + 270_000, action === "booking" ? session.end + 3_600_000 : session.start + 900_000);
    // Keep failures and the unstarted tail retryable. Save completed seats
    // as we go, so an ambiguous log write cannot turn a success into a retry.
    const errors = new Set(ids);
    try {
      const signal = AbortSignal.timeout(Math.max(0, deadline - +clock()));
      const send = await provider.sender(action, env, undefined, signal, event);
      const queue = recipients.values();
      // Wait for all four workers before marking any remaining seats as
      // failures, even if one worker loses its database connection.
      await Promise.allSettled(Array.from({ length: 4 }, async () => {
        for (const seat of queue) {
          if (+clock() >= deadline) return;
          const allowed = async () => {
            const { data, error } = await db.rpc("live_send_allowed", {
              p_press: id, p_seat: seat.id, p_phone: seat.phone,
            }).abortSignal(signal);
            if (error || +clock() >= deadline) throw Error("Check failed or deadline reached");
            return data === true;
          };
          const result = await send(seat, allowed).catch(() => "error" as const);
          if (result === "error") continue;
          errors.delete(seat.id);
          const saved = await db.from("live_control_results").update({ result }).eq("press_id", id).eq("registrant_id", seat.id)
            .abortSignal(AbortSignal.timeout(10_000));
          if (saved.error) console.error("[live-control] result unknown", { id });
        }
      }));
    } catch {
      console.error("[live-control] ActiveCampaign unavailable", { id });
    }
    const failed = Array.from(errors);
    for (let i = 0; i < failed.length; i += 100) {
      const saved = await db.from("live_control_results").update({ result: "error" })
        .eq("press_id", id).is("result", null).in("registrant_id", failed.slice(i, i + 100));
      if (saved.error) console.error("[live-control] error log write failed", { id });
    }
    await finish(db, id, await chat);
  });
  return `Sending to ${recipients.length} of ${confirmed.count}. Check the log for results.`;
}
