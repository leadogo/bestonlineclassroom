import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { INTEL_CHANNEL, postNotice } from "./slack.ts";
import { zoomAuth } from "./zoom-registration.ts";
import { googleAccess, names, readSheet, type Env, type Status } from "./funnel-sheet.ts";
import { liveCalendar } from "./funnel-calendar.ts";

type Session = {
  slug: string; date: string; status: Status; session: string | null; start: string;
  occurrence: string; occupied: boolean; calendar_id: string | null;
};
type Snapshot = {
  webinars: Record<string, string>; sessions: Session[]; days: string[]; recorded_seats: string[];
};

async function zoomWindows(webinars: Snapshot["webinars"], env: Env, send: typeof fetch, signal: AbortSignal) {
  const options = await zoomAuth(env, send)?.(signal);
  if (!options) throw Error("Zoom authentication failed");
  const windows = new Map<string, { occurrence: string; minutes: number }>();
  for (const slug of new Set(Object.values(names).map(n => n.slug))) {
    const id = webinars[slug];
    if (!/^\d+$/.test(id)) throw Error("Invalid webinar ID");
    const response = await send("https://api.zoom.us/v2/webinars/" + id, { ...options, method: "GET" });
    if (!response.ok) throw Error("Cannot read webinar");
    const webinar = await response.json();
    if (String(webinar.id) !== id || !Array.isArray(webinar.occurrences)) throw Error("Incomplete webinar");
    for (const item of webinar.occurrences) {
      if (item.status === "deleted") continue;
      const start = Date.parse(item.start_time);
      const key = slug + "/" + start;
      const minutes = item.duration ?? webinar.duration;
      if (!Number.isFinite(start) || !/^\d+$/.test(item.occurrence_id) || !Number.isInteger(minutes) ||
          minutes <= 0 || windows.has(key)) throw Error("Ambiguous Zoom window");
      windows.set(key, { occurrence: String(item.occurrence_id), minutes });
    }
  }
  return windows;
}

function prepare(sheet: Awaited<ReturnType<typeof readSheet>>, state: Snapshot,
  windows: Awaited<ReturnType<typeof zoomWindows>>, calendar: Awaited<ReturnType<typeof liveCalendar>>) {
  const sessions = new Map(state.sessions.map(row => [row.slug + "/" + row.date, row]));
  const held: string[] = [], blocked: string[] = [];
  const unsafe = new Set<string>();
  const unmatchedSlugs = new Set<string>();
  const updates = [];
  const diff: string[] = [];
  for (const [key, night] of sheet.nights) {
    const { slug, session } = names[night.title];
    const row = sessions.get(key);
    const zoom = windows.get(slug + "/" + night.start);
    const label = night.title + " " + night.date;
    // Vacation placeholders often have no occurrence or DB row. They cannot open a date.
    if (!row && night.status === "Vacation") continue;
    let problem;
    if (!zoom) problem = "no Zoom occurrence";
    else if (!row || row.session !== session || Date.parse(row.start) !== night.start || zoom.occurrence !== row.occurrence) {
      problem = "no matching Classroom occurrence";
    } else if (slug === "challenge" && zoom.minutes !== (session === "d2" ? 90 : 120)) problem = "wrong Zoom duration";
    if (problem) {
      held.push(problem + " for " + label);
      unsafe.add(key);
      unmatchedSlugs.add(slug);
    }
  }
  for (const [key, row] of sessions) {
    const night = sheet.nights.get(key);
    const status = night?.status ?? "Vacation";
    if (status === "Vacation" && row.status !== status && row.occupied) blocked.push("registrants on " + key);
    // An unmatched replacement must never close the original date.
    if (unsafe.has(key) || (!night && unmatchedSlugs.has(row.slug))) continue;
    if (row.status !== status) {
      diff.push(key + " " + row.status + " → " + status);
    }
    const calendar_id = calendar.plan(key, night && status !== "Vacation" ? night : null);
    if (status !== row.status || calendar_id !== row.calendar_id) {
      updates.push({ slug: row.slug, date: row.date, occurrence: row.occurrence, previous: row.status,
        previous_id: row.calendar_id, status, calendar_id });
    }
  }
  const days = [];
  const off = new Set(state.days);
  for (const [date, closed] of sheet.days) {
    if (off.has(date) === closed) continue;
    diff.push("AILG-R " + date + (closed ? " On → Off" : " Off → On"));
    if (closed && state.recorded_seats.includes(date)) blocked.push("registrants on " + date);
    days.push({ date, closed });
  }
  if (diff.length + held.length > 5) blocked.push("more than 5 schedule changes");
  return { updates, days, diff, held, blocked };
}

async function alert(db: SupabaseClient, note: string | null) {
  const table = () => db.from("live_directory_alerts");
  if (!note) return table().delete().like("issue", "funnel-calendar/%");
  const issue = "funnel-calendar/" + note.slice(0, 390);
  const claim = await table().upsert({ issue }, { ignoreDuplicates: true, onConflict: "issue" }).select("issue");
  if (!claim.error && !claim.data.length) return;
  const sent = await postNotice(INTEL_CHANNEL, { kind: "alert", headline: "Check Funnel Calendar", note: note.slice(0, 390) });
  if (!sent.ok) await table().delete().eq("issue", issue);
}

export async function syncDirectory(db: SupabaseClient, env: Env = process.env, send = fetch, now = Date.now(), dry = false) {
  const signal = AbortSignal.timeout(105_000);
  const run = randomUUID();
  let locked = false;
  let heldCount = 0;
  let stage = "configuration", seen = 0;
  const report = (ok: boolean, changed: number, held: string[], diff: string[] = [], calendar: string[] = []) => {
    console.info("[funnel-calendar]", { dry, stage, seen, changed, held: heldCount || held.length, calendar: calendar.length });
    return { ok, dry, stage, seen, changed, held, diff, calendar };
  };
  const { DIRECTORY_SHEET_ID: id, LIVE_CALENDAR_ID: target } = env;
  if (!id || !target || !env.DIRECTORY_REFRESH_TOKEN || !env.DIRECTORY_CLIENT_ID || !env.DIRECTORY_CLIENT_SECRET) {
    return report(false, 0, ["not configured"]);
  }
  try {
    stage = "database";
    if (!dry) {
      const lock = await db.rpc("claim_funnel_sync", { p_run: run }).abortSignal(signal);
      if (lock.error) throw Error();
      if (!lock.data) return report(false, 0, ["sync in progress"]);
      locked = true;
    }
    stage = "Sheets";
    const headers = await googleAccess(env, send, signal);
    const sheet = await readSheet(id, headers, send, signal, now);
    seen = sheet.seen;
    stage = "database";
    const snapshot = await db.rpc("funnel_snapshot", {}, { get: true }).abortSignal(signal);
    if (snapshot.error || !snapshot.data?.sessions?.length) throw Error();
    const state: Snapshot = snapshot.data;
    stage = "Zoom";
    const windows = await zoomWindows(state.webinars, env, send, signal);
    stage = "Calendar";
    const calendar = await liveCalendar(target, headers, send, signal);
    stage = "validation";
    const { updates, days, diff, held, blocked } = prepare(sheet, state, windows, calendar);
    const actions = calendar.changes.map(c => c.action + " " + c.key);
    const issues = [...blocked, ...held];
    heldCount = held.length + (blocked.length ? diff.length : 0);
    if (!dry && !blocked.length && (updates.length || days.length || actions.length)) {
      stage = "Calendar";
      await calendar.apply(async () => {
        stage = "database";
        const result = await db.rpc("sync_live_directory", { p_run: run, p_changes: updates, p_days: days }).abortSignal(signal);
        if (result.error) throw Error();
      });
    }
    if (!dry) await alert(db, issues.join(", ") || null);
    stage = blocked.length ? "blocked" : "complete";
    return report(!issues.length, dry || blocked.length ? 0 : diff.length, issues, diff, actions);
  } catch {
    const note = "Sync failed at " + stage + ". Check the schedule and Live Events calendar.";
    if (!dry) await alert(db, note);
    return report(false, 0, [note]);
  } finally {
    if (locked) await db.from("funnel_sync_lock").delete().eq("run", run);
  }
}
