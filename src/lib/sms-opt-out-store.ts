// The shared STOP list's reads and writes (sms-opt-out.ts holds the rules; this file holds the database and AC calls).
import { activeCampaignConfigured, addTag, api, contactId, tagId } from "@/lib/activecampaign";
import { db, pageAll } from "@/lib/db";
import { AC_TAG, acTagEnabled, flagLookup, last4, mergeReport, pushToRoezan, roezanPushEnabled, tagOptOut, toE164, type OptOutReason, type OptOutReport } from "@/lib/sms-opt-out";

type Row = { phone_e164: string; source: string; reason: OptOutReason | null; first_seen_at: string; last_seen_at: string; ac_tagged_at: string | null; roezan_pushed_at: string | null; cleared_at: string | null };

/** Writes (or refreshes) the row. Idempotent: a repeat keeps first_seen_at; last_seen_at is always the server's write time (the GET ?since= cursor), and a new STOP after a manual clear opts them out again. */
export async function recordOptOut(r: OptOutReport): Promise<{ created: boolean; row: Row }> {
  const t = () => db().from("sms_opt_outs"); // a fresh builder per call: a builder's URL is mutated by its filters
  const { data: had, error } = await t().select("*").eq("phone_e164", r.phone).maybeSingle<Row>();
  if (error) throw new Error(error.message);
  if (!had) {
    const ins = await t().insert({ phone_e164: r.phone, source: r.source, reason: r.reason, keyword: r.keyword, first_seen_at: r.at, last_seen_at: new Date().toISOString() }).select("*").single<Row>();
    if (!ins.error) return { created: true, row: ins.data };
    if (ins.error.code !== "23505") throw new Error(ins.error.message);
    return recordOptOut(r); // a concurrent report made it first: refresh that row instead
  }
  const upd = await t()
    .update(mergeReport(had, r, new Date().toISOString()))
    .eq("phone_e164", r.phone)
    .select("*")
    .single<Row>();
  if (upd.error) throw new Error(upd.error.message);
  return { created: false, row: upd.data };
}

/** AC contact by phone: AC's search matches phone among other fields, so only a contact whose phone is the same number counts. */
async function acContactByPhone(e164: string): Promise<string | null> {
  const r = await api<{ contacts: Array<{ id: string; phone: string | null }> }>(`/contacts?search=${encodeURIComponent(e164.slice(2))}&limit=20`);
  return r?.contacts.find((c) => toE164(c.phone) === e164)?.id ?? null;
}

/** The AC tag (behind SMS_OPTOUT_AC_TAG_ENABLED, OFF by default). Stamps ac_tagged_at when it lands; never throws. */
export async function tagOptOutInAc(phone: string): Promise<void> {
  const enabled = acTagEnabled() && activeCampaignConfigured();
  if (!enabled) return;
  try {
    const { data } = await db().from("registrants").select("email").eq("silent", false).eq("phone", phone).not("email", "is", null).limit(20);
    const emails = [...new Set((data ?? []).map((d) => String(d.email).toLowerCase()))];
    let tid: string | null = null;
    const ok = await tagOptOut(phone, emails, enabled, {
      byEmail: contactId,
      byPhone: acContactByPhone,
      tag: async (cid) => {
        tid ??= await tagId(AC_TAG);
        return tid ? addTag(cid, tid) : false;
      },
    });
    if (ok) await db().from("sms_opt_outs").update({ ac_tagged_at: new Date().toISOString() }).eq("phone_e164", phone);
    else console.error("[sms-opt-out] AC tag did not land", last4(phone));
  } catch (e) {
    console.error("[sms-opt-out] AC tag failed", last4(phone), e instanceof Error ? e.message : e);
  }
}

/** Every phone on the list now (not cleared), for the registrant feeds. ponytail: whole-list read; a phone IN filter per page when it passes ~50k rows. */
export async function optedOutPhones(): Promise<Set<string>> {
  const rows = await pageAll<{ phone_e164: string }>((from, to) => db().from("sms_opt_outs").select("phone_e164").is("cleared_at", null).order("phone_e164").range(from, to));
  return new Set(rows.map((r) => r.phone_e164));
}

/**
 * The registrant feeds' `sms_opt_out` (Katherine skips these phones): a lookup by phone. If the list cannot be read,
 * every value is undefined (the field drops out of the JSON) so the feed itself never breaks Katherine's calls.
 */
export async function optOutFlag(): Promise<(phone: string | null) => boolean | undefined> {
  const set = await optedOutPhones().catch((e) => {
    console.error("[sms-opt-out] list read failed", e instanceof Error ? e.message : e);
    return null;
  });
  return flagLookup(set);
}

/** The Roezan push (SMS_OPTOUT_ROEZAN_PUSH_ENABLED, OFF by default). Stamps roezan_pushed_at when the Zap hook took it; never throws. */
export async function pushOptOutToRoezan(row: Row): Promise<void> {
  try {
    const ok = await pushToRoezan(row, roezanPushEnabled(), process.env.SMS_OPTOUT_ROEZAN_PUSH_URL ?? "", async (url, body) => {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body, signal: AbortSignal.timeout(10_000) });
      return res.ok;
    });
    if (ok) await db().from("sms_opt_outs").update({ roezan_pushed_at: new Date().toISOString() }).eq("phone_e164", row.phone_e164);
  } catch (e) {
    console.error("[sms-opt-out] Roezan push failed", last4(row.phone_e164), e instanceof Error ? e.message : e);
  }
}
