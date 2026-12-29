import type { SupabaseClient } from "@supabase/supabase-js";
import { INTEL_CHANNEL, postNotice } from "./slack.ts";
import { partsInTz, zoned } from "./tz.ts";
import { zoomAuth } from "./zoom-registration.ts";

const slugs = new Map([["ailg_live", "ailg-l"], ["kai_live", "kai-live"], ["challenge", "challenge"]]);
const zone = "America/New_York";
type Env = Record<string, string | undefined>;
type Row = Record<string, string>;
type Window = { start: number; end: number };

function records(values: string[][], required: string): Row[] {
  const [header, ...rows] = values;
  if (!rows.length || new Set(header).size !== header.length || required.split(" ").some(h => !header.includes(h))) {
    throw Error("Invalid directory headers");
  }
  return rows.map(row => Object.fromEntries(header.map((key, i) => [key, (row[i] ?? "").trim()])));
}

async function readSheet(env: Env, send: typeof fetch, signal: AbortSignal) {
  const { DIRECTORY_SHEET_ID: id, DIRECTORY_CLIENT_ID: client_id, DIRECTORY_CLIENT_SECRET: client_secret,
    DIRECTORY_REFRESH_TOKEN: refresh_token } = env;
  if (!id || !/^[\w-]+$/.test(id) || !client_id || !client_secret || !refresh_token) throw Error("Missing Sheets configuration");
  const opts = { signal, cache: "no-store", redirect: "error" } as const;
  const auth = await send("https://oauth2.googleapis.com/token", {
    ...opts, method: "POST", body: new URLSearchParams({ grant_type: "refresh_token", client_id, client_secret, refresh_token }),
  });
  const token = auth.ok && (await auth.json()).access_token;
  if (!token) throw Error("Google authentication failed");
  async function get(path: string) {
    const response = await send("https://sheets.googleapis.com/v4/spreadsheets/" + id + path,
      { ...opts, headers: { authorization: "Bearer " + token } });
    if (!response.ok) throw Error("Cannot read directory");
    return response.json();
  }
  if ((await get("?fields=properties(title)")).properties.title !== "Funnel Directory") throw Error("Directory renamed");
  const { valueRanges } = await get("/values:batchGet?ranges=Sessions!A:S&ranges=Funnels!A:J");
  const sessions = records(valueRanges[0].values, "date day funnel session start_et status zoom_webinar_id zoom_occurrence_id title short_name landing_url thankyou_url join_path bridge_offer booking_url presenter ad_campaign_prefix notes zoom_check");
  const funnels = records(valueRanges[1].values, "funnel offer price whop_product booking_page deck_link ac_automation_id tag_prefix meta_naming_prefix pitch_offset_min");
  return { sessions, funnels };
}

// Use the classroom's allowlist, never choose the webinar or join URL from an editable cell.
async function zoomWindows(db: SupabaseClient, env: Env, send: typeof fetch, signal: AbortSignal) {
  const { data, error } = await db.from("events").select("slug,zoom_webinar_id")
    .eq("join_mode", "zoom").in("slug", [...slugs.values()]).abortSignal(signal);
  const authorize = zoomAuth(env, send);
  if (error || data?.length !== 3 || !authorize) throw Error("Missing webinar configuration");
  const options = await authorize(signal);
  if (!options) throw Error("Zoom authentication failed");
  const windows = new Map<string, Window>();
  for (const { slug, zoom_webinar_id: id } of data) {
    if (!/^\d+$/.test(id)) throw Error("Invalid webinar ID");
    const response = await send("https://api.zoom.us/v2/webinars/" + id, options);
    if (!response.ok) throw Error("Cannot read webinar");
    const webinar = await response.json();
    if (String(webinar.id) !== id || !Array.isArray(webinar.occurrences)) throw Error("Incomplete webinar");
    for (const item of webinar.occurrences) {
      if (item.status === "deleted") continue;
      const key = [slug, id, item.occurrence_id].join("/");
      const start = Date.parse(item.start_time);
      const duration = item.duration ?? webinar.duration;
      if (!Number.isFinite(start) || !Number.isInteger(duration) || duration <= 0 || windows.has(key)) {
        throw Error("Ambiguous Zoom window");
      }
      windows.set(key, { start, end: start + duration * 60_000 });
    }
  }
  return windows;
}

function prepare(rows: Row[], settings: Row[], windows: Map<string, Window>, now: number) {
  const funnels = settings.map(row => {
    const slug = slugs.get(row.funnel);
    const pitch = row.pitch_offset_min || "65";
    if (!slug || !/^\d{1,3}$/.test(pitch) || Number(pitch) > 120) throw Error("Invalid funnel");
    return { ...row, slug, pitch_offset_min: Number(pitch) };
  });
  if (funnels.length !== 3 || new Set(funnels.map(f => f.slug)).size !== 3) throw Error("Incomplete funnels");
  const skipped: number[] = [], drift: number[] = [];
  const keys = new Set<string>(), dates = new Set<string>();
  const sessions: Row[] = [];
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now);
  for (const [i, row] of rows.entries()) {
    if (!row.date) { skipped.push(i + 2); continue; }
    if (!/^\d{4}-\d\d-\d\d$/.test(row.date)) throw Error("Invalid date");
    // Ignore historical rows before checking their other cells or claiming duplicate keys.
    const rollover = row.date === "2028-01-01" && row.status === "Moved";
    if (row.date < today || (!row.date.startsWith("2027-") && !rollover)) continue;
    const slug = slugs.get(row.funnel);
    if (!slug) { skipped.push(i + 2); continue; }
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(row.start_et)) throw Error("Invalid time");
    const [year, month, day] = row.date.split("-").map(Number);
    const [hour, minute] = row.start_et.split(":").map(Number);
    const advertised = zoned(year, month, day, hour, minute, zone);
    if (+advertised <= now) continue;
    if (!["On", "Moved", "Vacation"].includes(row.status) ||
        !(slug === "challenge" ? ["d1", "d2"].includes(row.session) : !row.session)) throw Error("Invalid session");
    const local = partsInTz(advertised, zone);
    if (local.month !== month || local.day !== day || local.hour !== hour || local.minute !== minute) throw Error("Invalid ET date");
    const key = [slug, row.zoom_webinar_id, row.zoom_occurrence_id].join("/");
    const date = slug + "/" + row.date;
    if (keys.has(key) || dates.has(date)) throw Error("Duplicate date or occurrence");
    keys.add(key);
    dates.add(date);
    const zoom = windows.get(key);
    if (!zoom) throw Error("Missing Zoom occurrence");
    const minutes = (zoom.end - zoom.start) / 60_000;
    const durationOK = slug !== "challenge" || minutes === (row.session === "d2" ? 90 : 120);
    const match = zoom.start === +advertised && durationOK;
    if (!match || row.zoom_check !== "OK") drift.push(i + 2);
    sessions.push({ ...row, slug, day: advertised.toLocaleDateString("en-US", { timeZone: zone, weekday: "long" }),
      zoom_starts_at: new Date(zoom.start).toISOString(), zoom_ends_at: new Date(zoom.end).toISOString(),
      zoom_check: match ? "OK" : "Zoom says " + new Date(zoom.start).toLocaleString("en-US", { timeZone: zone }) + " ET" + (durationOK ? "" : ", " + minutes + " min") });
  }
  return { sessions, funnels, skipped, drift };
}

// One claim per incident across cron instances. A failed post can be retried.
async function alert(db: SupabaseClient, issue: string, note: string | null) {
  const table = () => db.from("live_directory_alerts");
  if (!note) return table().delete().eq("issue", issue);
  const claim = await table().upsert({ issue }, { ignoreDuplicates: true, onConflict: "issue" }).select("issue");
  if (claim.error || !claim.data.length) return;
  const sent = await postNotice(INTEL_CHANNEL, { kind: "alert", headline: "Check Funnel Directory", note: note.slice(0, 390) });
  if (!sent.ok) await table().delete().eq("issue", issue);
}

export async function syncDirectory(db: SupabaseClient, env: Env = process.env, send = fetch, now = Date.now()) {
  const signal = AbortSignal.timeout(35_000);
  let stage = "Sheets";
  try {
    const sheet = await readSheet(env, send, signal);
    stage = "Zoom";
    const windows = await zoomWindows(db, env, send, signal);
    stage = "validation";
    const { sessions, funnels, skipped, drift } = prepare(sheet.sessions, sheet.funnels, windows, now);
    stage = "database";
    let updated = 0;
    const occupied: string[] = [];
    while (sessions.length) {
      const result = await db.rpc("sync_live_directory", { p_sessions: sessions, p_funnels: funnels }).abortSignal(signal);
      if (!result.error) { updated = result.data; break; }
      // A rejected call rolls back in full. Retry only after removing the exact
      // occupied Vacation row. Any other error leaves the last good cache intact.
      const { code, details } = result.error;
      const index = sessions.findIndex(s => s.status === "Vacation" && s.zoom_webinar_id + "/" + s.zoom_occurrence_id === details);
      if (code !== "P5401" || index < 0) throw Error("Directory transaction failed");
      const [blocked] = sessions.splice(index, 1);
      occupied.push(blocked.slug + " " + blocked.date);
    }
    await alert(db, "sync", null);
    await alert(db, "vacation", occupied.length
      ? "Vacation rejected for sessions with registrants. Resolve seats first. " + occupied.join(", ") : null);
    await alert(db, "rows", skipped.length || drift.length
      ? `Skipped rows ${skipped.join(", ") || "none"}. Zoom mismatch rows ${drift.join(", ") || "none"}. Check the dates and IDs.` : null);
    return { ok: true, updated, skipped, drift, ...(occupied.length ? { occupied } : {}) };
  } catch {
    await alert(db, "sync", `Sync failed at ${stage}. The classroom retains the last good schedule.`);
    return { ok: false, stage };
  }
}
