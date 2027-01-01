import { syncResume } from "./invitations.ts";
import { hasReplay } from "./recorded-events.ts";
import { planLiveOutcomes, pushLiveOutcome } from "./live-outcomes.ts";
import { allowsRecordedOutreach } from "./events.ts";
import { CHALLENGE, KAI_LIVE, liveConfig } from "./live-events.ts";
// The outcome tags to ActiveCampaign, planned and pushed under a time budget (SPEC-post-session.md, A). Oct 20's 770
// registrants left about 2,700 tags; two unpaced requests per tag met the 5-a-second limit and every run died at 300 s.
// Now: newest session first, the session-end tags (they fire the replay and follow-up automations) before the rest, one
// contact lookup per email per run, and the run returns when the budget is spent; the next run continues.
import { addTag, writeInvitationFields, contactId, contactTagIds, ensureContact, lastAutomationEntry, removeContactTag, setLinks, tagId } from "./activecampaign.ts";
import { partsInTz } from "./tz.ts";
import { scheduleOf, sessionFor } from "./daily-schedule.ts";
import { db, pageAll } from "./db.ts";
import { tagsFor, type Outcome, type TagNames } from "./outcomes.ts";

export const PUSH_BUDGET_MS = 240_000;
/** A missed person gets the missed follow-up (automations 172 → 192) at most once in this many days (William, Nov 4 2026). */
export const MISSED_RERUN_DAYS = 14;
/** `ailgr_nurturemissed`: added by automation 172, starts 192; taken off with `ailgr_missed` so a re-run starts both again. */
export const NURTURE_MISSED_TAG = "ailgr_nurturemissed";
/** AILGR Missed: the automation the missed tag starts; its own entry date is the truth about the last follow-up. */
export const MISSED_AUTOMATION = "172";
/** Re-runs per pass, so the first night after ship never fires hundreds of follow-ups at once; the rest stay owed for the next pass (every 15 minutes). */
export const MISSED_RERUNS_PER_RUN = 50;

/** The later of two YYYY-MM-DD dates, either may be missing. */
export function latestDate(a: string | null, b: string | null): string | null {
  return !a ? b : !b ? a : a > b ? a : b;
}

const etDate = (iso: string) => { const p = partsInTz(new Date(iso), "America/New_York"); return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`; };
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);

/**
 * What a missed person's tag push does (SPEC-bookings-recovery.md M2). ActiveCampaign starts the follow-up only when the
 * tag is newly added, so a person who already carries it from an earlier miss got nothing (33 of 107 on Nov 2).
 * first = add the tag; rerun = take it (and the nurture tag) off, then add it; skip = they had the follow-up in the
 * last 14 days. `today` is the session the miss belongs to.
 */
export function missedAction(o: { lastRun: string | null; tagged: boolean; today: string }): "first" | "rerun" | "skip" {
  if (o.lastRun && daysBetween(o.lastRun, o.today) < MISSED_RERUN_DAYS) return "skip";
  return o.tagged ? "rerun" : "first";
}

/**
 * A missed tag is owed for this session unless this registrant row was already tagged on or after the session's day
 * (Eastern); moved-in rows keep their id across sessions (106 of Nov 3's 207 missed were skipped that way). A row
 * tagged for an earlier session is owed again only for today's or yesterday's session, so a first run never sends a
 * week-old replay.
 */
export function missedOwed(lastSentAt: string | undefined, sessionDate: string, today: string): boolean {
  if (!lastSentAt) return true;
  if (etDate(lastSentAt) >= sessionDate) return false;
  return daysBetween(sessionDate, today) <= 1;
}
export const SESSION_END_KEYS = ["attended", "missed", "left_early", "stayed_40min", "saw_offer_no_click"] as const;

export type Planned = { resumeEventId?: string; registrant_id: string; email: string; first_name: string; tag: string; session_date: string; end: boolean; /** the `missed` tag: the repeat-miss rule decides what happens (SPEC-bookings-recovery.md M2) */ missed?: boolean; /** the `registered` tag: the links ride with it (SPEC-friday-unattended.md, E1) */ registered?: boolean };

/** Newest session first, session-end tags before the rest; the given order otherwise (sort is stable). */
export function orderTags(items: Planned[]): Planned[] {
  return [...items].sort((a, b) => (a.session_date < b.session_date ? 1 : a.session_date > b.session_date ? -1 : Number(b.end) - Number(a.end)));
}

/** Every tag still owed for the sessions of the last 8 days, in push order. The dry run's list and the digest's owed count. */
export async function planOutcomeTags(now = Date.now()): Promise<Planned[]> {
  const since = new Date(now - 8 * 86_400_000).toISOString().slice(0, 10);
  const today = etDate(new Date(now).toISOString());
  const { data: events } = await db().from("events").select("*");
  const out: Planned[] = [];
  for (const e of (events ?? []) as Array<{ id: string; slug: string; timezone: string; start_time: string; video_seconds: number | null; days?: number[] | null; tags?: TagNames | null }>) {
    if (!allowsRecordedOutreach(e)) continue;
    const names = (e.tags ?? {}) as TagNames;
    const endNames = new Set(SESSION_END_KEYS.map((k) => names[k]).filter((n): n is string => Boolean(n)));
    // Paged: a Tuesday night alone can put the 8-day window past the 1,000-row answer cap.
    const rows = await pageAll<Record<string, unknown>>((from, to) => db().from("registrant_outcomes").select("*").eq("event_id", e.id).gte("session_date", since).neq("source", "test").not("email", "is", null).order("session_date", { ascending: false }).order("registrant_id").range(from, to));
    const ids = rows.map((r) => r.registrant_id as string);
    const have = new Set<string>();
    const lastMissed = new Map<string, string>();
    // 100 ids a time: at most nine tags each keeps every answer under the cap.
    for (let i = 0; i < ids.length; i += 100) {
      const { data: done, error } = await db().from("outcome_tags").select("registrant_id, tag, sent_at").in("registrant_id", ids.slice(i, i + 100));
      if (error || !done) throw Error("Outcome tag history unavailable");
      for (const d of done) {
        have.add(`${d.registrant_id}:${d.tag}`);
        if (d.tag === names.missed && String(d.sent_at) > (lastMissed.get(d.registrant_id) ?? "")) lastMissed.set(d.registrant_id, String(d.sent_at));
      }
    }
    for (const r of rows) {
      const session = sessionFor(scheduleOf(e), r.session_date as string);
      const over = Boolean(session && now >= session.end.getTime() + 30 * 60_000);
      for (const tag of tagsFor(r as unknown as Outcome, names, over)) {
        const missed = tag === names.missed;
        if (missed ? !missedOwed(lastMissed.get(r.registrant_id as string), r.session_date as string, today) : have.has(`${r.registrant_id}:${tag}`)) continue;
        const resume = e.slug === "ailg-r" && tag === names.left_early && tag === "ailgr_leftearly";
        out.push({ ...(resume && { resumeEventId: e.id }), registrant_id: r.registrant_id as string, email: r.email as string, first_name: String(r.first_name ?? ""), tag, session_date: r.session_date as string, end: endNames.has(tag), registered: hasReplay(e.slug) && tag === names.registered, ...(missed ? { missed: true } : {}) });
      }
    }
  }
  return orderTags(out);
}

/** Whether another tag fits: the budget counts from the run's start. */
export function withinBudget(startedMs: number, nowMs: number, budgetMs = PUSH_BUDGET_MS): boolean {
  return nowMs - startedMs < budgetMs;
}

/** The digest still counts only recorded-room tags. Dry and push share this
 * combined plan, including seats waiting for a complete Zoom report. */
export async function planCronOutcomes(now = Date.now(), budgetMs = PUSH_BUDGET_MS) {
  const recorded = await planOutcomeTags(now);
  const live = await planLiveOutcomes(now, budgetMs).catch(() => {
    console.error("[live-outcomes] Session read failed");
    return { planned: [], waiting: 0, emptyReports: 0, invalidRows: 0 };
  });
  return { plan: [...recorded, ...live.planned], waiting: live.waiting, emptyReports: live.emptyReports, invalidRows: live.invalidRows };
}

/** Pushes in plan order until the budget is spent. A tag that lands is recorded in `outcome_tags` so it is never sent twice; a contact ActiveCampaign does not have is created first (the Zap may not have run); a call that fails or times out costs that tag only, and it stays owed. */
export async function pushOutcomeTags(opts: { budgetMs?: number } = {}): Promise<{ sent: number; failed: number; owed: number; emptyReports: number; invalidRows: number }> {
  const t0 = Date.now();
  const { plan, waiting, emptyReports, invalidRows } = await planCronOutcomes(t0, opts.budgetMs);
  const liveIds = new Map<string, string>();
  const cids = new Map<string, string | null>();
  const reruns = { left: MISSED_RERUNS_PER_RUN };
  let sent = 0, failed = 0;
  for (let i = 0; i < plan.length && withinBudget(t0, Date.now(), opts.budgetMs); i++) {
    const p = plan[i];
    // Challenge stays preview-only. Only reviewed Katherine history may reach AC.
    if ("live" in p && p.live.slug === CHALLENGE) continue;
    if ("live" in p && p.live.slug === KAI_LIVE) {
      const prefix = liveConfig[KAI_LIVE].ac.tags + "_";
      if (!p.live.history?.length || !p.live.history.every(tag => tag.startsWith(prefix))) continue;
    }
    try {
      let cid = cids.get(p.email);
      if (cid === undefined) { cid = (await contactId(p.email)) ?? (await ensureContact(p.email, p.first_name || p.email.split("@")[0], null)); cids.set(p.email, cid); }
      if ("live" in p) {
        if (cid && await pushLiveOutcome(p, cid, liveIds)) sent++;
        else failed++;
        continue;
      }
      const tid = await tagId(p.tag);
      if (cid && tid && p.missed) {
        const r = await pushMissed(cid, tid, p.session_date, reruns);
        if (r === "failed") { failed += 1; continue; }
        if (r === "held") continue; // over this pass's re-run cap: stays owed for the next pass
        // (registrant_id, tag) is the key: a repeat miss updates the row's sent_at so the planner stops owing it.
        const w = await db().from("outcome_tags").upsert({ registrant_id: p.registrant_id, tag: p.tag, sent_at: new Date().toISOString() });
        if (w.error) console.error("[outcome-push] missed tag not recorded", { registrant_id: p.registrant_id, err: w.error.message });
        if (r !== "skip") sent += 1;
        continue;
      }
      if (cid && tid && p.resumeEventId) {
        try {
          await syncResume(cid, p.email, p.first_name, p.resumeEventId);
        } catch {
          // A stale replay must not be sent. Even a failed clear must leave
          // the original left-early outcome independent of invitation sync.
          console.error("[seat-links] resume sync failed");
          await writeInvitationFields({ id: cid }, [{ field: "124", value: "" }])
            .catch(() => console.error("[seat-links] resume clear failed"));
        }
      }
      if (cid && tid && (await addTag(cid, tid))) {
        await db().from("outcome_tags").insert({ registrant_id: p.registrant_id, tag: p.tag });
        sent += 1;
        // A registration the instant path missed still gets its links within the hour (SPEC-friday-unattended.md, E1); a failure here is logged, the sweep catches it.
        if (p.registered) { const t = await db().from("registrants").select("token").eq("id", p.registrant_id).maybeSingle(); if (t.data?.token && !(await setLinks(p.email, String(t.data.token)))) console.error("[outcome-push] links not written", { registrant_id: p.registrant_id }); }
      } else failed += 1;
    } catch (err) {
      console.error("[outcome-push] tag failed", { tag: p.tag, err: String(err) });
      failed += 1;
    }
  }
  return { sent, failed, owed: plan.length + waiting - sent, emptyReports, invalidRows };
}

/** The repeat-miss rule against ActiveCampaign and the run log; "failed" leaves the tag owed for the next run. */
async function pushMissed(cid: string, missedTid: string, sessionDate: string, reruns: { left: number }): Promise<"first" | "rerun" | "skip" | "held" | "failed"> {
  const [tags, last, entered, nurtureTid] = await Promise.all([
    contactTagIds(cid),
    db().from("missed_followups").select("run_date").eq("contact_id", cid).order("run_date", { ascending: false }).limit(1).maybeSingle(),
    lastAutomationEntry(cid, MISSED_AUTOMATION),
    tagId(NURTURE_MISSED_TAG),
  ]);
  if (!tags || last.error || entered === undefined) return "failed";
  const lastRun = latestDate((last.data?.run_date as string | undefined) ?? null, entered ? etDate(entered) : null);
  const action = missedAction({ lastRun, tagged: tags.has(missedTid), today: sessionDate });
  if (action === "skip") return "skip";
  if (action === "rerun") {
    if (reruns.left <= 0) return "held";
    reruns.left -= 1;
    for (const t of [missedTid, nurtureTid]) {
      const ct = t ? tags.get(t) : undefined;
      if (ct && !(await removeContactTag(ct))) return "failed";
    }
  }
  if (!(await addTag(cid, missedTid))) return "failed";
  await db().from("missed_followups").upsert({ contact_id: cid, run_date: sessionDate });
  return action;
}
