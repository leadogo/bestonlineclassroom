import { allPages, LINK_BUDGET_MS, linkSources, type AcContact } from "./ac-links.ts";
import { acApi, writeInvitationFields, type InvitationField } from "./activecampaign.ts";
import { cleanName } from "./chat-filter.ts";
import { easternCalendarDate } from "./daily-schedule.ts";
import { db } from "./db.ts";
import { invitationAudience } from "./invitation-audience.ts";
import { invitationUrl, issueLinks, seatFields, seatTargets, SHORT_CODE, type Invitation, type Target } from "./invitations.ts";
import { AILG_LIVE, CHALLENGE, KAI_LIVE } from "./live-events.ts";
import { readUpcoming } from "./live-upcoming.ts";
import { isTestIdentity, nameFromEmail, normalizeEmail } from "./registrants.ts";
import { invitationsEnabled, recordings, reserveRecordings } from "./silent-registration.ts";

const liveFields = [
  [AILG_LIVE, "125", "128"], [KAI_LIVE, "126", "129"], [CHALLENGE, "127", "130"],
] as const;
const dayLabel = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "long", day: "numeric" });

export async function nextTargets(now: Date): Promise<Target[]> {
  const { events } = await readUpcoming(db(), now.getTime(), true);
  return liveFields.flatMap(([kind]) => {
    const next = events.find(e => e.event === kind && e.status === "On" && Date.parse(e.session_start_iso) > now.getTime());
    return next ? [{ kind, scope: next.session_date, expires_at: next.session_start_iso }] : [];
  });
}

// Send both fields in one update. Clear a stale pair if the schedule runs out.
export function nextFields(links: Invitation[], katherine = true): InvitationField[] {
  return liveFields.flatMap(([kind, field, day]) => {
    if (!katherine && kind === KAI_LIVE) return [];
    const link = links.find(l => l.kind === kind);
    return [
      { field, value: link ? invitationUrl(link.code) : "" },
      { field: day, value: link ? dayLabel.format(new Date(link.expires_at)) : "" },
    ];
  });
}

async function funnelSources() {
  const sources = linkSources(true, "").map(path => path.split("&orders")[0]);
  for (const id of ["4744", "4745"]) sources.push("/contacts?listid=" + id + "&status=1");
  sources.push("/contacts?tagid=514"); // Challenge has no list.
  // Read existing tags only. tagId() would create missing tags.
  const tags = await allPages<{ tag: string; id: string }>("/tags", p => (p as { tags: { tag: string; id: string }[] }).tags);
  for (const t of tags) {
    if (/^(src:(ailg-r|ailg-l|kai-live|challenge)|(ailgr|ailg-l|kail|chal)_registered)$/.test(t.tag)) {
      sources.push("/contacts?tagid=" + t.id);
    }
  }
  return [...new Set(sources)].sort();
}

type Page = {
  contacts: (AcContact & { contactTags: string[] })[];
  contactTags?: { id: string; contact: string; tag: string }[];
  fieldValues?: { contact: string; field: string; value: string }[] };
type Cursor = { source: string; position: number; day: string; complete: boolean };

// Verify ownership and the exact advertised instance. A copied AC value must
// never become another contact's personal link.
async function existingLinks(page: Page, now: Date) {
  const codes = new Set<string>();
  for (const f of page.fieldValues ?? []) {
    if (!["122", "123", "125", "126", "127"].includes(String(f.field))) continue;
    const code = f.value?.split("/").at(-1);
    if (code && SHORT_CODE.test(code) && f.value === invitationUrl(code)) codes.add(code);
  }
  if (!codes.size) return [];
  const { data, error } = await db().from("invitation_links").select("*")
    .in("code", [...codes]).gt("expires_at", now.toISOString()).returns<Invitation[]>();
  if (error) throw Error("Invitation read failed");
  return data ?? [];
}

export async function sweepInvitations(opts: {
  apply: boolean; backfill?: boolean; budgetMs?: number; now?: Date;
}) {
  const deadline = Date.now() + (opts.budgetMs ?? LINK_BUDGET_MS);
  const now = opts.now ?? new Date();
  const day = easternCalendarDate(now);
  const result = { scanned: 0, excluded: 0, katherineExcluded: 0, pending: 0, written: 0, failed: 0, truncated: false };
  const scheduled = opts.apply && !opts.backfill;
  if (opts.apply && (process.env.silent_recording_registration_enabled !== "1" ||
      (scheduled && process.env.next_event_links_enabled !== "1"))) throw Error("Invitation writes disabled");
  let cursor: Cursor | null = null;
  if (scheduled) {
    const { data, error } = await db().from("invitation_sweep").select("*").eq("id", true).maybeSingle<Cursor>();
    if (error) throw Error("Sweep progress unavailable");
    if (data?.day === day && data.complete) return result;
    if (data && !data.complete) cursor = data;
  }
  async function checkpoint(source: string, position: number, complete = false) {
    if (!scheduled) return;
    const { error } = await db().from("invitation_sweep").upsert({ id: true, day, source, position, complete });
    if (error) throw Error("Could not checkpoint invitation sweep");
  }
  const live = await nextTargets(now);
  const seen = new Set<string>();
  for (const source of await funnelSources()) {
    if (cursor && source < cursor.source) continue;
    let position = source === cursor?.source ? cursor.position : 0;
    for (;;) {
      if (Date.now() >= deadline) {
        await checkpoint(source, position);
        return { ...result, truncated: true };
      }
      const page = await acApi<Page>(source + "&orders[id]=ASC&include=fieldValues,contactTags&limit=100&offset=" + position);
      if (!Array.isArray(page?.contacts)) throw Error("Contact page unavailable");
      const tags = new Map(page.contactTags?.map(t => [String(t.id), t]));
      const existing = await existingLinks(page, now);
      for (const c of page.contacts) {
        if (Date.now() >= deadline) {
          await checkpoint(source, position);
          return { ...result, truncated: true };
        }
        position++;
        const email = normalizeEmail(c.email);
        if (seen.has(c.id) || !email || isTestIdentity(email) || (opts.apply && !invitationsEnabled(email))) continue;
        seen.add(c.id);
        result.scanned++;
        if (!Array.isArray(c.contactTags)) throw Error("Contact tags unavailable");
        const audience = invitationAudience(new Set(c.contactTags.map(id => {
          const row = tags.get(String(id));
          if (!row?.tag || !/^\d+$/.test(String(row.tag)) || String(row.contact) !== String(c.id)) throw Error("Incomplete contact tags");
          return String(row.tag);
        })));
        if (audience === "excluded") { result.excluded++; continue; }
        const katherine = audience === "all";
        if (!katherine) result.katherineExcluded++;
        const slugs = recordings.filter(slug => katherine || slug !== "kai-r");
        const targets = [...live.filter(t => katherine || t.kind !== KAI_LIVE), ...(opts.backfill ? seatTargets(slugs, now) : [])];
        const have = new Map((page.fieldValues ?? []).filter(f => String(f.contact) === String(c.id)).map(f => [String(f.field), f.value]));
        const links = existing.filter(l => l.email === email && targets.some(t =>
          t.kind === l.kind && t.scope === l.scope && (!t.scope || Date.parse(t.expires_at) === Date.parse(l.expires_at))));
        const wanted = [...nextFields(links, katherine), ...(opts.backfill ? seatFields(links) : [])];
        if (links.length === targets.length && wanted.every(f => (have.get(f.field) ?? "") === f.value)) continue;
        result.pending++;
        if (!opts.apply) continue;
        try {
          const person = { email, first_name: cleanName(c.firstName ?? "") ?? nameFromEmail(email),
            phone: (c.phone ?? "").trim().slice(0, 32) };
          if (opts.backfill && (await reserveRecordings(person, undefined, slugs)).length !== slugs.length) throw Error("Reservation pending");
          const issued = targets.length ? await issueLinks(person, targets) : [];
          const fields = [...nextFields(issued, katherine), ...seatFields(issued)];
          await writeInvitationFields({ id: c.id }, fields.filter(f => f.value !== (have.get(f.field) ?? "")));
          result.written++;
        } catch {
          result.failed++;
        }
      }
      if (page.contacts.length < 100) break;
      await checkpoint(source, position);
    }
  }
  await checkpoint("", 0, true);
  return result;
}
