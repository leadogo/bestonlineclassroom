// The three emails (SPEC-reminders.md): the confirmation with its calendar invite the moment someone registers,
// and the reminders the cron sends. Builds the variables once from the registrant, the event and the session.
import type { SupabaseClient } from "@supabase/supabase-js";
import { AILG_LIVE, liveJoinUrl, liveSession } from "./live-events.ts";
import { liveConfirmation } from "./live-confirmation.ts";
import { ordinal, partsInTz } from "./tz.ts";
import { db } from "./db.ts";
import type { EventRow } from "./events.ts";
import { CONFIRMATION_BODY, CONFIRMATION_SUBJECT, TRANSPARENCY_FOOTER, fill } from "./email-templates.ts";
import { calendarInvite } from "./ics.ts";
import { sendEmail } from "./postmark.ts";
import { isTestIdentity, joinUrl, replayUrl, TOKEN_RE } from "./registrants.ts";
import { toHtml } from "./reminders.ts";
import type { Session } from "./daily-schedule.ts";

const APP = (process.env.NEXT_PUBLIC_APP_URL ?? "https://bestonlineclassroom.com").replace(/\/$/, "");
const SKOOL = process.env.SKOOL_URL ?? "";
const REPLY_TO = process.env.REPLY_TO ?? "admin@bookmoreshowings.com";

export type Person = { id: string; first_name: string; email: string; token: string };

/** "7:00 PM ET / 5:00 PM MT" and "Monday, September 21st", the way the site's emails already say it. */
export function sessionWords(session: Session, timezone: string): { time: string; date: string } {
  const t = (tz: string, label: string) => `${new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(session.start)} ${label}`;
  const p = partsInTz(session.start, timezone);
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long" }).format(session.start);
  const month = new Intl.DateTimeFormat("en-US", { timeZone: timezone, month: "long" }).format(session.start);
  return { time: `${t("America/New_York", "ET")} / ${t("America/Denver", "MT")}`, date: `${weekday}, ${month} ${ordinal(p.day)}` };
}

export function emailVars(p: Person, e: EventRow, session: Session): Record<string, string> {
  const w = sessionWords(session, e.timezone);
  const replay = replayUrl(p.token, undefined, e.slug);
  return {
    first_name: p.first_name,
    title: e.title,
    host_name: e.host_name,
    // ?src= tells the room which link brought the person in (join-sources.ts): email body vs calendar entry.
    join_url: `${joinUrl(p.token)}?src=email`,
    event_link: `${joinUrl(p.token)}?src=calendar`,
    replay_url: replay,
    replay_link: replay,
    webinar_time: w.time,
    webinar_date: w.date,
    start_local: w.time,
    skool_link: SKOOL,
  };
}

export function withFooter(text: string, footer: boolean, token: string): string {
  return `${text}\n\n${footer ? `${TRANSPARENCY_FOOTER}\n\n` : ""}To stop these emails: ${APP}/u/${token}`;
}

/** The confirmation: subject and body from the event (defaults otherwise), the invite attached, once per registrant. */
export async function sendConfirmation(p: Person, e: EventRow, session: Session): Promise<{ ok: boolean; error?: string }> {
  const vars = emailVars(p, e, session);
  const subject = fill(e.confirmation?.subject || CONFIRMATION_SUBJECT, vars);
  const body = fill(e.confirmation?.body || CONFIRMATION_BODY, vars);
  const text = withFooter(body, e.confirmation?.footer !== false, p.token);
  // Jeremy (2026-09-20): a real invite, 1h15 on the calendar; the description points to the next live session, not the replay (MAR-31).
  const ics = calendarInvite(p, e, session, vars.join_url, REPLY_TO);
  const res = await sendEmail({ to: p.email, subject, text, html: toHtml(text), tag: "confirmation", attachments: [inviteAttachment(ics)] });
  if (res.ok) await db().from("registrants").update({ confirmation_sent_at: new Date().toISOString() }).eq("id", p.id);
  else console.error("[mailer] confirmation failed", { registrant: p.id, error: res.error });
  return res;
}

function inviteAttachment(ics: string) {
  return { name: "invite.ics", content: Buffer.from(ics, "utf8").toString("base64"), contentType: "text/calendar; method=REQUEST" };
}

export type DeferConfirmation = (task: () => Promise<void>) => void;

// Only the initial register_live insert schedules mail. Old-link joins never send.
export function queueLiveConfirmation(client: SupabaseClient, id: string, token: string, defer?: DeferConfirmation) {
  const mode = process.env.live_confirmation_enabled;
  if (!defer || (mode !== "1" && mode !== "team") || !TOKEN_RE.test(token)) return;
  defer(async () => {
    try {
      const { data: p, error } = await client.from("registrants")
        .select("first_name,email,token,session_date,event:events!inner(slug,join_mode,host_name)")
        .eq("id", id).eq("event.slug", AILG_LIVE).eq("event.join_mode", "zoom")
        .is("blocked_at", null).is("confirmation_sent_at", null).eq("no_email", false)
        .maybeSingle<Person & { session_date: string; event: { host_name: string } }>();
      if (error) throw Error("lookup");
      if (!p || p.token !== token || !p.email || isTestIdentity(p.email) || !/^[a-z0-9._%+'-]+@[a-z0-9.-]+[.][a-z]{2,}$/i.test(p.email)) return;
      if (mode === "team" && !process.env.LIVE_CONFIRMATION_TEST_EMAILS?.split(",").some(e => e.trim().toLowerCase() === p.email.toLowerCase())) return;
      const session = await liveSession(client, { date: p.session_date });
      if (!session) return;
      const { short_name, session_start_iso, session_end_iso } = session.details;
      const start = new Date(session_start_iso);
      const end = new Date(session_end_iso);
      const link = liveJoinUrl(token);
      const copy = liveConfirmation(p.first_name || "there", p.email, start, end, link,
        new URL("/calendar/" + token, link).href, APP + "/u/" + token);
      const ics = calendarInvite(p, { title: short_name, host_name: p.event.host_name, join_mode: "zoom" },
        { date: p.session_date, start, end }, link, REPLY_TO);
      const sent = await sendEmail({ to: p.email, ...copy, tag: "live-confirmation", trackLinks: false, attachments: [inviteAttachment(ics)] });
      if (!sent.ok) throw Error("send");
      const saved = await client.from("registrants").update({ confirmation_sent_at: new Date().toISOString() })
        .eq("id", id).is("confirmation_sent_at", null);
      if (saved.error) throw Error("stamp");
    } catch {
      console.error("[mailer] live confirmation failed", { registrant: id });
    }
  });
}

/** A reminder rule for one registrant. */
export async function sendReminder(rule: { key: string; subject: string; body: string }, p: Person, e: EventRow, session: Session, footer = false): Promise<{ ok: boolean; error?: string }> {
  const vars = emailVars(p, e, session);
  const text = withFooter(fill(rule.body, vars), footer, p.token);
  return sendEmail({ to: p.email, subject: fill(rule.subject, vars), text, html: toHtml(text), tag: rule.key });
}

const LINK_SUBJECT = "Your link for today's {{title}}";
const LINK_BODY = `Hi {{first_name}},

As promised, here is your personal link for today's {{title}} at {{start_local}}:
{{join_url}}

It's an online classroom page that opens right in your browser, on a laptop or your phone. No Zoom needed. Open it a few minutes early and turn the sound on when it starts.

See you there,
{{host_name}}`;

/** The link on request: what Katherine sends when someone on the reminder call asks for it by email. */
export async function sendLinkEmail(p: Person, e: EventRow, session: Session): Promise<{ ok: boolean; error?: string }> {
  const vars = emailVars(p, e, session);
  const text = withFooter(fill(LINK_BODY, vars), false, p.token);
  return sendEmail({ to: p.email, subject: fill(LINK_SUBJECT, vars), text, html: toHtml(text), tag: "link_request" });
}
