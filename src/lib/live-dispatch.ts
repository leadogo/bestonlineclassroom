import type { SupabaseClient } from "@supabase/supabase-js";
import { acApi } from "./activecampaign.ts";
import { botReady, canPreview, controlSession, trigger, inWindow, loadControl, type Recipient, type Send } from "./live-control.ts";
import { liveJoinUrl } from "./live-events.ts";
import { TOKEN_RE } from "./registrants.ts";
import { toE164 } from "./sms-opt-out.ts";

type Env = Record<string, string | undefined>;
type Action = Send | "remove";
type Actor = { id: string; role: string };
type Chat = "off" | "posted" | "removed" | "failed";
const booking = "https://join.bookmoreshowings.com/book/ailg-live";

export async function kaitlyn(bot: string | null, remove: boolean, env: Env, send = fetch): Promise<Chat> {
  if (env.kaitlyn_zoom_enabled !== "1") return "off";
  const region = env.RECALL_REGION ?? "us-east-1";
  if (!botReady(bot, env)) return "failed";
  const path = remove ? "leave_call" : "send_chat_message";
  const response = await send(`https://${region}.recall.ai/api/v1/bot/${bot}/${path}/`, {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { Authorization: "Token " + env.RECALL_API_KEY, "Content-Type": "application/json" },
    body: remove ? undefined : JSON.stringify({ to: "everyone", message: "Here’s the link to book your call: " + booking + "?utm_content=chat" }),
  });
  return response.ok ? (remove ? "removed" : "posted") : "failed";
}

// Only look up pre-provisioned MAR-43 triggers. Never create contacts, tags or
// automations. A duplicate tag (422) is not proof of a new send.
export async function tagSender(action: Send, env: Env, api = acApi) {
  const name = trigger(action, env);
  if (!name) throw Error("Missing live trigger");
  const found = await api<{ tags: { id: string; tag: string }[] }>("/tags?search=" + name);
  const tag = found?.tags.find(row => row.tag === name)?.id;
  if (!tag || !/^\d+$/.test(tag)) throw Error("Missing live trigger");
  return async (seat: Recipient, allowed: () => Promise<boolean>) => {
    type Contact = { id: string; email: string; phone: string };
    const list = await api<{ contacts: Contact[] }>("/contacts?email=" + encodeURIComponent(seat.email));
    const contact = list?.contacts.length === 1 ? list.contacts[0] : null;
    if (!contact || !/^\d+$/.test(contact.id) || contact.email.toLowerCase() !== seat.email.toLowerCase()
      || toE164(contact.phone) !== seat.phone) return false;
    if (action === "rejoin") {
      // Field 89 must still point to this seat, even after a later signup.
      const fields = await api<{ fieldValues: { field: string; value: string }[] }>(`/contacts/${contact.id}/fieldValues?limit=100`);
      if (!TOKEN_RE.test(seat.token) || !fields?.fieldValues.some(f => f.field === "89" && f.value === liveJoinUrl(seat.token))) return false;
    }
    if (!await allowed()) return false;
    const response = await api<{ contactTag: { id: string } }>("/contactTags", {
      method: "POST", body: JSON.stringify({ contactTag: { contact: contact.id, tag } }),
    });
    return Boolean(response?.contactTag?.id);
  };
}

type Providers = { sender: typeof tagSender; bot: typeof kaitlyn };
const providers: Providers = { sender: tagSender, bot: kaitlyn };

async function finish(db: SupabaseClient, id: string, accepted: number, chat: Chat) {
  const result = await db.from("live_control_presses").update({ accepted, chat }).eq("id", id);
  if (result.error) console.error("[live-control] log update failed", { id });
}

export async function runPress(db: SupabaseClient, actor: Actor | null, event: string, date: string, action: Action,
  confirmed: string | null, optOuts: () => Promise<Set<string>>, after: (work: () => Promise<void>) => void,
  env: Env = process.env, provider = providers, clock = () => new Date()) {
  if (!actor || !date || !canPreview(actor.role, event, date, env)) return "Access denied.";
  const now = clock();
  const claim = async (eventId: string, feed: string, seats: Recipient[]) => {
    const { data, error } = await db.rpc("claim_live_send", {
      p_event: eventId, p_day: date, p_actor: actor.id, p_action: action, p_feed: feed, p_ids: seats.map(s => s.id),
    });
    if (error) throw Error("Cannot reserve recipients");
    return data as string | null;
  };

  // The emergency stop never waits for a working attendance or messaging provider.
  if (action === "remove") {
    const session = await controlSession(db, date, now);
    if (!session || !inWindow(session, now) || !botReady(session.bot, env)) return "Kaitlyn is unavailable.";
    const id = await claim(session.eventId, "bot", []);
    if (!id) return "Check the session before removing Kaitlyn.";
    const outcome = await provider.bot(session.bot, true, env).catch(() => "failed" as const);
    await finish(db, id, 0, outcome);
    return outcome === "removed" ? "Kaitlyn removal requested." : "Removal failed. Remove Kaitlyn in Zoom.";
  }
  if ((action !== "booking" && action !== "rejoin") || env.live_sends_enabled !== "1"
    || env.zoom_attendance_enabled !== "1" || (action === "rejoin" && env.live_rejoin_enabled !== "1")) return "Sending is off.";
  if (!confirmed) return "Confirm the audience first.";
  const fresh = await loadControl(db, date, optOuts, now, env);
  if (fresh?.view.disabled[action]) return fresh.view.disabled[action];
  if (!fresh || !fresh.targets[action].length || fresh.view.keys?.[action] !== confirmed) return "Audience changed. Review and confirm again.";
  const { session, targets, view } = fresh;
  const recipients = targets[action];
  const id = await claim(session.eventId, view.feed, recipients);
  if (!id) return "Audience changed or already claimed. Refresh before sending.";

  // The admin gets the page back immediately. One confirmed press owns this
  // work, with no scheduled sends, automatic retries or replay of unknowns.
  after(async () => {
    const chat = action === "booking" ? provider.bot(session.bot, false, env).catch(() => "failed" as const) : Promise.resolve("off" as const);
    let accepted = 0;
    const deadline = Math.min(+now + 270_000, action === "booking" ? session.end + 3_600_000 : session.start + 900_000);
    try {
      const send = await provider.sender(action, env);
      const queue = recipients.values();
      // The existing AC client paces these workers together at <5 calls/s.
      await Promise.all(Array.from({ length: 4 }, async () => {
        for (const seat of queue) {
          if (+clock() >= deadline) return;
          const allowed = async () => {
            const { data, error } = await db.rpc("live_send_allowed", { p_press: id, p_seat: seat.id, p_phone: seat.phone });
            return !error && data === true && +clock() < deadline;
          };
          if (await send(seat, allowed).catch(() => false)) accepted++;
        }
      }));
    } catch {
      console.error("[live-control] ActiveCampaign unavailable", { id });
    }
    await finish(db, id, accepted, await chat);
  });
  return `Sending to ${recipients.length}. Check the log for results.`;
}
