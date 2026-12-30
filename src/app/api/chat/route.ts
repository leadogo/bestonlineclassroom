import { offDays } from "@/lib/off-days";
import { LIVE_SLUG_FILTER } from "@/lib/events";
import { after } from "next/server";
import { MAX_BODY, POST_GAP_MS, slackLine } from "@/lib/chat";
import { autoGhostReason, checkMessage } from "@/lib/chat-filter";
import { db } from "@/lib/db";
import { moveIn, reportRoomJoin, roomDateFor } from "@/lib/move-in";
import { clientIp, ipBlocked } from "@/lib/ip";
import { mine } from "@/lib/reactions";
import { TOKEN_RE } from "@/lib/registrants";
import { scheduleOf, sessionFor } from "@/lib/daily-schedule";
import { postToChatChannel } from "@/lib/slack";
import { tagNow } from "@/lib/tagging";
import { katherineReply } from "@/lib/katherine";
import { asAutopilot, asMode, kaitlynHandle } from "@/lib/kaitlyn";
import { isBelief, isQuestion } from "@/lib/engagement";
import { forwardCallRequest, PHONE_RE } from "@/lib/call-requests";

export const dynamic = "force-dynamic";
// Kaitlyn answers in after(): a human-shaped pause of up to 25 s plus the model, past the platform's default function duration.
export const maxDuration = 60;

const HISTORY = 300;
const SELECT = "id, registrant_id, team_member_id, author_name, role, body, offset_seconds, reactions, mentions, mention_names, kind, created_at";

async function registrant(token: string) {
  if (!TOKEN_RE.test(token)) return null;
  const { data } = await db().from("registrants").select("id, event_id, session_date, first_name, email, phone, blocked_at, ghosted_at, ip, source, token, site_registration_id, room_join_reported_at, event:events!inner(slug, timezone, start_time, video_seconds, days, katherine_enabled, belief_phrases, kaitlyn_mode, kaitlyn_facts, cta_at_seconds, autopilot, captions_url, captions_offset_seconds, chapters, outline)").eq("token", token).not("event.slug", "in", LIVE_SLUG_FILTER).maybeSingle();
  if (!data) return null;
  const ev = data.event as unknown as { slug: string; timezone: string; start_time: string; video_seconds: number | null; days: number[]; katherine_enabled?: boolean; belief_phrases?: string[]; kaitlyn_mode?: string | null; kaitlyn_facts?: string | null; cta_at_seconds?: number | null; autopilot?: string | null; captions_url?: string | null; captions_offset_seconds?: number | string | null; chapters?: Array<{ at: number; label: string }>; outline?: string | null } | null;
  // The date the room shows (SPEC-link-opens.md, B): the running session when it is live and this row still sits behind it (a scanner-looking open the render did not move, a Linux-desktop agent). Reads and lines use it; a POSTed line moves the row.
  const { date: roomDate, behind } = ev ? roomDateFor(scheduleOf(ev, await offDays()), data.session_date as string) : { date: data.session_date as string, behind: false };
  const start = ev ? sessionFor(scheduleOf(ev), roomDate)?.start ?? null : null;
  // Kaitlyn's view of the event: her mode and switches, the fact sheet, and the transcript of the presentation (the room's captions) so she knows what William is saying when they type.
  return { ...data, roomDate, behind, sessionStart: start ? start.toISOString() : null, katherine: Boolean(ev?.katherine_enabled), beliefPhrases: ev?.belief_phrases ?? undefined, kaitlyn: { slug: ev?.slug ?? "", kaitlyn_mode: asMode(ev?.kaitlyn_mode), kaitlyn_facts: ev?.kaitlyn_facts ?? null, cta_at_seconds: ev?.cta_at_seconds ?? null, autopilot: asAutopilot(ev?.autopilot), captions_url: ev?.captions_url ?? null, captions_offset_seconds: ev?.captions_offset_seconds ?? 0, chapters: Array.isArray(ev?.chapters) ? ev!.chapters : [], video_seconds: ev?.video_seconds ?? null, outline: ev?.outline ?? null } };
}

/** GET ?token=&after=<id>&since=<iso>: new real messages after `after`, and deletes/reactions since `since`. */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const r = await registrant(q.get("token") ?? "");
  if (!r) return Response.json({ error: "Not found" }, { status: 404 });
  if (r.blocked_at) return Response.json({ error: "Removed" }, { status: 403 });
  const after_ = Number(q.get("after") ?? 0) || 0;
  const since = q.get("since") ?? "";
  // Ghosted people see their own rows; nobody else does.
  const scope = () => {
    const q = db().from("chat_messages").select(SELECT).eq("event_id", r.event_id).eq("session_date", r.roomDate).or(`and(visibility.eq.all,visible_to.is.null),registrant_id.eq.${r.id},visible_to.eq.${r.id}`);
    return r.sessionStart ? q.gte("created_at", r.sessionStart) : q;
  };

  const fresh = after_ === 0
    ? await scope().is("deleted_at", null).order("id", { ascending: false }).limit(HISTORY)
    : await scope().is("deleted_at", null).gt("id", after_).order("id").limit(HISTORY);
  if (fresh.error) return Response.json({ error: "Lookup failed" }, { status: 500 });
  const news = after_ === 0 ? (fresh.data ?? []).reverse() : (fresh.data ?? []);

  let updated: Array<{ id: number; reactions: Record<string, number>; deleted: boolean }> = [];
  if (since && after_ > 0) {
    // A line hidden after a ghost (visibility "author") reads as deleted to everyone but its author, who keeps seeing it.
    const u = await db().from("chat_messages").select("id, reactions, deleted_at, author_name, visibility, registrant_id").eq("event_id", r.event_id).eq("session_date", r.roomDate).lte("id", after_).gt("updated_at", since).limit(200);
    updated = (u.data ?? []).map((m) => ({ id: m.id, reactions: (m.reactions as Record<string, number>) ?? {}, deleted: Boolean(m.deleted_at) || (m.visibility !== "all" && m.registrant_id !== r.id), name: m.author_name as string }));
  }
  const own = after_ === 0 ? await mine(r.id, news.map((m) => m.id)) : [];
  return Response.json({ new: news, updated, now: new Date().toISOString(), you: r.id, mine: own }, { headers: { "cache-control": "no-store" } });
}

/** POST { token, body, offset }: a real attendee message, relayed to Slack in the background. */
export async function POST(request: Request) {
  let b: { token?: string; body?: string; offset?: number; mentions?: string[]; call_me?: boolean };
  try {
    b = (await request.json()) as typeof b;
  } catch {
    return Response.json({ error: "Invalid request." }, { status: 400 });
  }
  const r = await registrant(String(b.token ?? ""));
  if (!r) return Response.json({ error: "Not found" }, { status: 404 });
  const ip = clientIp(request.headers);
  if (r.blocked_at || (await ipBlocked(ip))) return Response.json({ error: "Chat is unavailable." }, { status: 403 });
  if (!r.ip && ip) after(async () => { await db().from("registrants").update({ ip, ip_seen_at: new Date().toISOString() }).eq("id", r.id).is("ip", null); });
  let body = String(b.body ?? "").trim().slice(0, MAX_BODY);
  if (!body) return Response.json({ error: "Type a message first." }, { status: 422 });
  // A phone number posts only if they asked for a call (the room then sees a note, the team sees the number); otherwise the number comes out.
  const phone = PHONE_RE.exec(body)?.[0] ?? null;
  const callMe = phone !== null && b.call_me === true;
  if (phone) body = body.replace(PHONE_RE, callMe ? "(phone number sent to the team)" : "").replace(/\s{2,}/g, " ").trim() || (callMe ? "(phone number sent to the team)" : "");
  if (!body) return Response.json({ error: "Type a message first." }, { status: 422 });
  // Telling the room it is a recording, saying "scam" or posting a crude emoji ghosts you on the spot (William ghosts
  // these by hand within a minute, every time): the line never shows, you still see your own rows, and the desk shows
  // why, before the filter can refuse the line. A question about a replay is fine.
  const ghostWhy = r.ghosted_at ? null : autoGhostReason(body);
  if (ghostWhy) {
    const g = await db().from("registrants").update({ ghosted_at: new Date().toISOString(), auto_ghost_reason: ghostWhy }).eq("id", r.id).is("ghosted_at", null);
    if (g.error) console.error("[chat] auto-ghost failed", { code: g.error.code });
  }
  const ghosted = Boolean(r.ghosted_at) || ghostWhy !== null;
  const verdict = checkMessage(body);
  if (!verdict.ok) return Response.json({ error: verdict.reason }, { status: 422 });

  const last = await db().from("chat_messages").select("created_at").eq("registrant_id", r.id).order("id", { ascending: false }).limit(1).maybeSingle();
  if (last.data && Date.now() - new Date(last.data.created_at).getTime() < POST_GAP_MS) {
    return Response.json({ error: "One message at a time." }, { status: 429 });
  }
  const offset = typeof b.offset === "number" && Number.isFinite(b.offset) ? Math.max(0, Math.floor(b.offset)) : 0;
  // Mentions: registrant ids in this session, or m:<team member id>; anything else is dropped.
  const wanted = Array.isArray(b.mentions) ? b.mentions.map(String).slice(0, 10) : [];
  const mentions: string[] = [];
  const mention_names: string[] = [];
  if (wanted.length) {
    const rids = wanted.filter((m) => /^[0-9a-f-]{36}$/i.test(m));
    const mids = wanted.filter((m) => /^m:[0-9a-f-]{36}$/i.test(m)).map((m) => m.slice(2));
    if (rids.length) for (const x of (await db().from("registrants").select("id, first_name").eq("event_id", r.event_id).eq("session_date", r.roomDate).in("id", rids)).data ?? []) { mentions.push(x.id as string); mention_names.push(x.first_name as string); }
    if (mids.length) for (const x of (await db().from("team_members").select("id, display_name").in("id", mids)).data ?? []) { mentions.push(`m:${x.id}`); mention_names.push(x.display_name as string); }
  }
  // A line is a person (SPEC-link-opens.md, B): a row the render did not move becomes tonight's now, with the room_join the render skipped; a move another row of theirs blocks still posts the line under tonight.
  if (r.behind && (await moveIn(r, r.roomDate))) after(() => reportRoomJoin(r, r.roomDate));
  const ins = await db()
    .from("chat_messages")
    .insert({ event_id: r.event_id, session_date: r.roomDate, registrant_id: r.id, author_name: r.first_name, role: "attendee", body, offset_seconds: offset, visibility: ghosted ? "author" : "all", mentions, mention_names, is_question: isQuestion(body), belief: isBelief(body, r.beliefPhrases) })
    .select(SELECT)
    .single();
  if (ins.error) {
    console.error("[chat] insert failed", { code: ins.error.code });
    return Response.json({ error: "Please try again." }, { status: 500 });
  }
  if (r.source !== "test" && !ghosted) after(() => postToChatChannel(slackLine(r.first_name, r.phone, r.email, body)));
  if (callMe && phone) after(() => forwardCallRequest({ registrantId: r.id, eventId: r.event_id, sessionDate: r.roomDate, firstName: r.first_name, email: r.email, phone, message: String(b.body ?? "").slice(0, 500), offset }));
  after(() => tagNow(r.id, "asked_question"));
  // Katherine answers the replay question (switch per event), a few seconds later, once per person.
  if (r.katherine && !ghosted) after(() => katherineReply({ id: r.id, event_id: r.event_id, session_date: r.roomDate, first_name: r.first_name }, body, offset));
  // Kaitlyn decides what to do with it (switch per event): drafts for the desk in shadow, posts the routine replies herself in assisted and auto.
  // A ghosted person is still answered; her replies to them are private (SPEC-kaitlyn-ghosts.md, B0).
  if (r.kaitlyn.kaitlyn_mode !== "off") after(() => kaitlynHandle({ reg: { id: r.id, event_id: r.event_id, session_date: r.roomDate, first_name: r.first_name, source: String(r.source ?? ""), ghosted, email: r.email }, event: r.kaitlyn, message: { id: ins.data.id as number, body, offset, sessionMinute: r.sessionStart ? Math.max(0, Math.floor((Date.now() - new Date(r.sessionStart).getTime()) / 60_000)) : null }, katherine: r.katherine }));
  return Response.json({ message: ins.data });
}
