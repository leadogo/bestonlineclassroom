import { acApi, addTag, contactTagIds, removeContactTag } from "./activecampaign.ts";
import { attendanceTags, reviewedFunnels, sessionReview } from "./attendance-release.ts";
import { db, pageAll } from "./db.ts";
import { KAI_LIVE, liveConfig } from "./live-events.ts";
import { tagsFor, type TagNames } from "./outcomes.ts";
import { zoomReport, type Participant } from "./zoom-report.ts";

type Session = {
  event_id: string;
  session_date: string;
  starts_at: string;
  ends_at: string;
  kaitlyn_bot_id: string | null;
  zoom_starts_at: string | null;
  zoom_ends_at: string | null;
  session: string | null;
  zoom_occurrence_id: string;
  event: { slug: string; zoom_webinar_id: string; pitch_at_seconds: number | null; tags: TagNames };
};
type Seat = {
  id: string;
  email: string;
  first_name: string | null;
  zoom_registrant_id: string | null;
  outcome_tags: { tag: string }[];
};
export type LivePlan = {
  registrant_id: string;
  email: string;
  first_name: string;
  tag: string;
  session_date: string;
  end: true;
  live: { slug: string; names: TagNames; keepRegistered: boolean; history?: string[] };
};

const keys = ["attended", "left_early", "missed", "registered"] as const;

function validNames(names: string[]) {
  return names.every(n => typeof n === "string" && n.trim() && !/ailgr/i.test(n))
    && new Set(names.map(n => n.trim().toLowerCase())).size === names.length;
}

function attendance(seats: Seat[], participants: Participant[]) {
  const byId = new Map(seats.filter(s => s.zoom_registrant_id).map(s => [s.zoom_registrant_id, s]));
  const byEmail = new Map(seats.map(s => [s.email.trim().toLowerCase(), s]));
  const matched = new Set<string>();
  let invalidRows = 0;
  const visits = new Map<string, { join: number; leave: number }>();
  for (const row of participants) {
    if (row.status === "in_waiting_room") continue;
    const seat = byId.get(row.registrant_id ?? null) ?? byEmail.get(row.user_email?.trim().toLowerCase() ?? "");
    if (!seat) continue;
    // A bad interval is still a match. Don't turn that person into a
    // no-show, or let one bad row hide a valid rejoin.
    matched.add(seat.id);
    const join = Date.parse(row.join_time ?? "");
    const leave = Date.parse(row.leave_time ?? "");
    if (!(join <= leave)) {
      invalidRows++;
      continue;
    }
    const prior = visits.get(seat.id);
    visits.set(seat.id, { join: Math.min(join, prior?.join ?? join), leave: Math.max(leave, prior?.leave ?? leave) });
  }
  return { visits, matched, invalidRows };
}

export async function planLiveOutcomes(now: number, budgetMs: number) {
  const planned: LivePlan[] = [];
  let waiting = 0, emptyReports = 0, invalidRows = 0;
  if (process.env.live_outcomes_enabled !== "1" || budgetMs <= 0) return { planned, waiting, emptyReports, invalidRows };
  // Bound live reads separately so a Zoom outage cannot consume the room push.
  const signal = AbortSignal.timeout(Math.min(30_000, budgetMs));
  const until = new Date(now - 30 * 60_000).toISOString();
  const since = new Date(now - 8 * 86_400_000).toISOString();
  // Catch up in time order so two outstanding nights leave the latest result.
  const sessions = await pageAll<Session>((from, to) => {
    const query = db().from("live_sessions")
      .select("event_id, session_date, session, kaitlyn_bot_id, starts_at, ends_at, zoom_starts_at, zoom_ends_at, zoom_occurrence_id, event:events!inner(slug, join_mode, zoom_webinar_id, pitch_at_seconds, tags)")
      .eq("event.join_mode", "zoom")
      .or(`and(zoom_ends_at.is.null,ends_at.gte.${since},ends_at.lte.${until}),and(zoom_ends_at.gte.${since},zoom_ends_at.lte.${until})`);
    return query.neq("status", "Vacation").order("ends_at").order("event_id").order("session_date").range(from, to).abortSignal(signal).returns<Session[]>();
  });
  for (const session of sessions) {
    if (signal.aborted) break;
    const { event, session_date } = session;
    if (event.slug === "ailg-r") continue;
    const context = { event: event.slug, session_date };
    try {
      // These funnels must never fall through to the legacy pitch writer,
      // including when collection is OFF or a review is missing.
      const reviewed = reviewedFunnels.includes(event.slug);
      const seats = await pageAll<Seat>((from, to) => db().from("registrants")
        .select("id, email, first_name, zoom_registrant_id, outcome_tags(tag)")
        .eq("event_id", session.event_id).eq("session_date", session_date).is("blocked_at", null).neq("source", "test").not("email", "is", null)
        .order("id").range(from, to).abortSignal(signal));
      const snapshot = reviewed ? await sessionReview(session, signal) : null;
      if (reviewed && !snapshot?.ready) {
        waiting += seats.length;
        continue;
      }
      const history = new Map<string, string[]>();
      if (snapshot) {
        for (const row of snapshot.review.rows) {
          history.set(row.registrant_id, attendanceTags(snapshot.funnel, session_date, row, snapshot.offer));
        }
      }
      const outcomes = new Set([event.tags?.attended, event.tags?.left_early, event.tags?.missed]);
      const done = (s: Pick<Seat, "outcome_tags">) => s.outcome_tags.some(t => outcomes.has(t.tag));
      const owed = seats.filter(s => {
        if (!snapshot) return !done(s);
        const names = history.get(s.id);
        return names?.length && names.some(name => !s.outcome_tags.some(t => t.tag === name));
      });
      if (!owed.length) continue;
      waiting += owed.length;
      // The Katherine event seeded in 060 has empty tags. Use FREA's exact
      // registration name even if an unrelated mapping exists on the row.
      const registrationTag = event.slug === KAI_LIVE ? liveConfig[KAI_LIVE].ac.tags + "_registered" : event.tags?.registered;
      if (!validNames(snapshot ? [registrationTag] : keys.map(key => event.tags?.[key]))) {
        console.error("[live-outcomes] missing or unsafe tags", context);
        continue;
      }
      // Registration moves to the next session at start. A later seat owns
      // the shared registered tag, and a later result supersedes an old retry.
      const later = await pageAll<Pick<Seat, "email" | "outcome_tags">>((from, to) => db().from("registrants")
        .select("email, outcome_tags(tag)").eq("event_id", session.event_id).gt("session_date", session_date)
        .neq("source", "test").not("email", "is", null).order("id").range(from, to).abortSignal(signal));
      const registered = new Set(later.map(s => s.email.toLowerCase()));
      if (snapshot) {
        for (const seat of owed) {
          const names = history.get(seat.id)!;
          planned.push({ registrant_id: seat.id, email: seat.email, first_name: seat.first_name ?? "", tag: names[0],
            session_date, end: true, live: { slug: event.slug, names: { registered: registrationTag },
              history: names, keepRegistered: registered.has(seat.email.toLowerCase()) } });
          waiting--;
        }
        continue;
      }
      const superseded = new Set(later.filter(done).map(s => s.email.toLowerCase()));
      const pending = owed.filter(s => !superseded.has(s.email.toLowerCase()));
      waiting -= owed.length - pending.length;
      if (!pending.length) continue;
      const rows = await zoomReport(event.zoom_webinar_id, session.zoom_occurrence_id, signal);
      if (!rows.length) {
        emptyReports++;
        console.error("[live-outcomes] empty-report", context);
        continue;
      }
      const { visits, matched, invalidRows: skipped } = attendance(seats, rows);
      invalidRows += skipped;
      if (!matched.size) {
        console.error("[live-outcomes] no matched participants", context);
        continue;
      }
      const pitch = event.pitch_at_seconds === null ? null : Date.parse(session.starts_at) + event.pitch_at_seconds * 1000;
      if (pitch === null) console.info("[live-outcomes] No pitch set, counting all joiners as attended", event.slug, session_date);
      for (const seat of pending) {
        const visit = visits.get(seat.id);
        if (!visit && matched.has(seat.id)) continue; // only invalid intervals, retry this seat
        const left_early = !!visit && pitch !== null && visit.leave < pitch;
        const [tag] = tagsFor({
          attended: !!visit && !left_early, left_early, missed: !visit,
          registered: false, watched_replay: false, stayed_40min: false, asked_question: false,
          clicked_offer: false, saw_offer_no_click: false,
        }, event.tags, true);
        planned.push({ registrant_id: seat.id, email: seat.email, first_name: seat.first_name ?? "", tag, session_date,
          end: true, live: { slug: event.slug, names: event.tags, keepRegistered: registered.has(seat.email.toLowerCase()) } });
        waiting--;
      }
    } catch {
      console.warn("[live-outcomes] session unavailable", context);
      if (signal.aborted) break;
    }
  }
  return { planned, waiting, emptyReports, invalidRows };
}

// Only dated Katherine history is created on first write. Rolling tags and
// other live funnels require exact, pre-provisioned names.
function datedKailOutcome(p: LivePlan, name: string) {
  return p.live.slug === KAI_LIVE && /^\d{4}-\d{2}-\d{2}$/.test(p.session_date) &&
    ["attended", "leftearly", "stayed", "noshow"].some(outcome => name === `kail_${p.session_date}_${outcome}`);
}

export async function pushLiveOutcome(p: LivePlan, cid: string, ids: Map<string, string>) {
  const names = p.live.names;
  const history = p.live.history;
  const required = history ? [...history, ...(p.live.keepRegistered ? [] : [names.registered])] : keys.map(k => names[k]);
  for (const name of required) {
    if (ids.has(name)) continue;
    const result = await acApi<{ tags: { id: string; tag: string }[] }>("/tags?search=" + encodeURIComponent(name) + "&limit=100");
    if (!result) return false;
    const match = result.tags.find(t => t.tag === name);
    let id = match?.id;
    if (!match && history && datedKailOutcome(p, name)) {
      const created = await acApi<{ tag: { id: string } }>("/tags", {
        method: "POST", body: JSON.stringify({ tag: { tag: name, tagType: "contact", description: "bestonlineclassroom" } }),
      });
      id = created?.tag.id;
    }
    if (!id || String(id) === "447") return false;
    ids.set(name, String(id));
  }
  const current = await contactTagIds(cid);
  if (!current) return false;
  if (history) {
    for (const name of history) {
      const id = ids.get(name)!;
      if (!current.has(id) && !await addTag(cid, id)) return false;
    }
    if (!p.live.keepRegistered) {
      const registered = current.get(ids.get(names.registered)!);
      if (registered && !await removeContactTag(registered)) return false;
    }
    const saved = await db().from("outcome_tags").upsert(
      history.map(tag => ({ registrant_id: p.registrant_id, tag })), { ignoreDuplicates: true });
    return !saved.error;
  }
  const desired = ids.get(p.tag)!;
  if (!current.has(desired) && !await addTag(cid, desired)) return false;
  // Remove previous outcomes for this funnel and clear registered last. A
  // partial failure retries from the actual AC state without re-adding a tag.
  for (const key of keys) {
    if (key === "registered" && p.live.keepRegistered) continue;
    const id = ids.get(names[key])!;
    const link = current.get(id);
    if (id !== desired && link && !await removeContactTag(link)) return false;
  }
  const saved = await db().from("outcome_tags").insert({ registrant_id: p.registrant_id, tag: p.tag });
  return !saved.error;
}
