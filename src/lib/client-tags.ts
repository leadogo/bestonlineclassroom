import { type AcClient, acApiWithStatus, attachTag, contactId, contactIdByPhone } from "./activecampaign.ts";
import { normalizeEmail } from "./registrants.ts";
import { escapeMrkdwn, INTEL_CHANNEL, NOTE_MAX_CHARS, postNotice, type Notice } from "./slack.ts";

const tags = { client_bms: "505", kai_buyer: "506" } as const;
type Tag = keyof typeof tags;
const boards = [
  { id: "18443509224", email: "email_mm9wgm9m", tag: "client_bms" },
  { id: "3911515653", email: "text", tag: "client_bms" },
  { id: "18443514289", email: "lookup_mm9xzf82", tag: "kai_buyer" },
] as const;
type Board = typeof boards[number];
const testColumn = "boolean_mma1xtyx";
type Column = { id: string; text: string | null; email?: string; checked?: boolean; display_value?: string };
type Row = { name: string; column_values: Column[]; phones: { text: string | null }[] };
type Page = { items: Row[]; cursor: string | null };

function readRow(board: Board, row: Row) {
  if (board.id === "18443509224") {
    const flag = row.column_values.find(c => c.id === testColumn);
    if (!flag) throw Error("Missing TEST record column");
    if (/\btest\b/i.test(row.name) || flag.checked || flag.text === "v") return null;
  }
  const column = row.column_values.find(c => c.id === board.email);
  const raw = board.tag === "kai_buyer" ? column?.display_value : column?.email ?? column?.text;
  const email = normalizeEmail(raw);
  const phone = row.phones.find(p => p.text?.trim())?.text?.trim() || null;
  return { email, phone };
}

async function readMonday(token: string, send: typeof fetch, dry: boolean) {
  const emails = { client_bms: new Map<string, string | null>(), kai_buyer: new Map<string, string | null>() };
  const missing: string[] = [];
  for (const board of boards) {
    const columns = board.id === "18443509224" ? [board.email, testColumn] : [board.email];
    const fields = `{ cursor items { name
      column_values(ids: ${JSON.stringify(columns)}) {
        id text
        ... on EmailValue { email }
        ... on CheckboxValue { checked }
        ... on MirrorValue { display_value }
      }
      phones: column_values(types: [phone]) { text }
    } }`;
    let cursor: string | null = null;
    do {
      const query: string = cursor
        ? `query Next($cursor: String!) { next_items_page(limit: 100, cursor: $cursor) ${fields} }`
        : `query First { boards(ids: ["${board.id}"]) { items_page(limit: 100) ${fields} } }`;
      const variables = cursor ? { cursor } : {};
      // Dry requests must use GET throughout, including the read-only GraphQL query.
      const params = new URLSearchParams({ query, variables: JSON.stringify(variables) });
      const response = await send("https://api.monday.com/v2" + (dry ? "?" + params : ""), {
        method: dry ? "GET" : "POST",
        headers: { Authorization: token, "API-Version": "2024-10", "Content-Type": "application/json" },
        body: dry ? undefined : JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000), cache: "no-store",
      });
      if (!response.ok) throw Error("Monday read failed");
      const { data, errors } = await response.json();
      const page: Page = cursor ? data?.next_items_page : data?.boards?.[0]?.items_page;
      if (errors?.length || !Array.isArray(page?.items) || (page.cursor !== null &&
          (typeof page.cursor !== "string" || !page.cursor || cursor === page.cursor))) throw Error("Incomplete Monday page");
      for (const row of page.items) {
        const contact = readRow(board, row);
        if (!contact) continue;
        const { email, phone } = contact;
        if (!email) missing.push(row.name);
        else if (!emails[board.tag].get(email)) emails[board.tag].set(email, phone);
      }
      cursor = page.cursor;
    } while (cursor);
  }
  return { emails, missing };
}

function counts() {
  return { seen: 0, tagged: 0, already: 0, notInAC: 0, wouldTag: 0 };
}
type Counts = Record<Tag, ReturnType<typeof counts>>;

function summary(result: Counts, missing: string[], reason?: string): Notice {
  const headline = reason ? "Nightly client tag sync stopped early — " + reason : "Nightly client tags";
  const numbers = (Object.keys(tags) as Tag[]).map(tag => {
    const n = result[tag];
    return `${tag} — ${n.seen} seen, ${n.tagged} newly tagged, ${n.already} already, ${n.notInAC} not in AC`;
  });
  const names = missing.map(name => escapeMrkdwn(name.replace(/\s+/g, " ").trim()));
  const note = names.length ? "Monday rows without a valid email — " + names.join(", ") : null;
  if (note && note.length > NOTE_MAX_CHARS) return { kind: "digest", headline, numbers,
    note: `${names.length} Monday rows without a valid email`, detail: names };
  return { kind: "digest", headline, numbers, note };
}

// Load membership once per tag. Two reads per existing buyer would exceed the
// function budget at four requests/second, even before any new tag lands.
async function members(tag: Tag, client: AcClient) {
  const ids = new Set<string>();
  const emails = new Set<string>();
  for (let offset = 0; ; offset += 100) {
    const path = `/contacts?tagid=${tags[tag]}&limit=100&offset=${offset}`;
    const { body } = await acApiWithStatus<{ contacts: { id: string; email: string }[] }>(path, {}, client);
    if (!Array.isArray(body?.contacts)) throw Error("AC membership failed");
    for (const contact of body.contacts) {
      ids.add(String(contact.id));
      const email = normalizeEmail(contact.email);
      if (email) emails.add(email);
    }
    if (body.contacts.length < 100) return { ids, emails };
  }
}

export async function syncClientTags(env: Record<string, string | undefined>, send: typeof fetch, dry: boolean) {
  const result = { client_bms: counts(), kai_buyer: counts() };
  async function notify(reason?: string, missing: string[] = []) {
    if (dry || !(reason || result.client_bms.tagged || result.kai_buyer.tagged || missing.length)) return true;
    const posted = await postNotice(INTEL_CHANNEL, summary(result, missing, reason), { fetch: send });
    return posted.ok;
  }

  const token = env.MONDAY_API_TOKEN?.trim();
  const base = env.ACTIVECAMPAIGN_API_URL?.replace(/\/$/, "");
  const key = env.ACTIVECAMPAIGN_API_KEY;
  if (!token || !base || !key) {
    const reason = !token ? "monday_token_missing" : "ac_config_missing";
    await notify(reason);
    return { ok: false, reason };
  }
  const client = { base, key, send, interval: 251 };
  const directory = await readMonday(token, send, dry).catch(() => null);
  if (!directory) {
    const reason = "monday_read_failed";
    await notify(reason);
    return { ok: false, dry, reason };
  }
  const { emails, missing } = directory;
  let reason: string | undefined;
  try {
    const byEmail = new Map<string, string | null>();
    for (const tag of Object.keys(tags) as Tag[]) {
      const n = result[tag];
      n.seen = emails[tag].size;
      if (!n.seen) continue;
      const have = await members(tag, client);
      for (const [email, phone] of emails[tag]) {
        if (have.emails.has(email)) {
          n.already++;
          continue;
        }
        if (!byEmail.has(email)) byEmail.set(email, await contactId(email, client));
        const id = byEmail.get(email) ?? (phone ? await contactIdByPhone(phone, client) : null);
        if (!id) {
          n.notInAC++;
          continue;
        }
        if (have.ids.has(id)) {
          n.already++;
          continue;
        }
        const action = dry ? "wouldTag" : await attachTag(id, tags[tag], client);
        if (action === "failed") throw Error("AC tag failed");
        n[action]++;
        have.ids.add(id);
      }
    }
  } catch {
    reason = "ac_sync_failed";
  }
  if (!await notify(reason, missing)) reason ??= "slack_failed";
  const report = { dry, counts: result, noEmail: missing.length };
  return reason ? { ok: false, reason, ...report } : { ok: true, ...report };
}
