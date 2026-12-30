import { randomUUID } from "node:crypto";
import { zone, type Night } from "./funnel-sheet.ts";

type Entry = {
  id: string; etag: string; summary: string; description: string;
  start: { dateTime: string }; end: { dateTime: string };
  extendedProperties: { private: { owner: string; night: string } };
  attendees?: unknown[]; recurrence?: unknown; recurringEventId?: string;
};
type Body = Omit<Entry, "id" | "etag">;
type Change = { action: "create" | "update" | "delete"; key: string; id: string; before?: Entry; body?: Body };
const owner = "classroom-live-2027";
const newId = () => "boc" + randomUUID().replaceAll("-", "");
const validId = /^boc[a-f0-9]{32}$/;
const fields = ({ summary, description, start, end, extendedProperties }: Body) =>
  ({ summary, description, start, end, extendedProperties });

export async function liveCalendar(calendar: string, headers: { authorization: string }, send: typeof fetch, signal: AbortSignal) {
  // Reject primary, personal addresses, paths, and aliases. Never enumerate calendars.
  if (!/^[a-z0-9_-]+@group\.calendar\.google\.com$/i.test(calendar)) throw Error("Invalid calendar ID");
  const base = "https://www.googleapis.com/calendar/v3/calendars/" + encodeURIComponent(calendar) + "/events";
  const existing = new Map<string, Entry>();
  const query = new URLSearchParams({ privateExtendedProperty: "owner=" + owner, maxResults: "2500" });
  do {
    const response = await send(base + "?" + query, { headers, cache: "no-store", redirect: "error", signal });
    if (!response.ok) throw Error("Calendar unavailable");
    const page = await response.json();
    if (page.summary !== "Live Events" || !Array.isArray(page.items)) throw Error("Wrong calendar");
    for (const event of page.items as Entry[]) {
      const tag = event.extendedProperties?.private;
      if (tag?.owner !== owner) continue;
      if (!tag.night || !validId.test(event.id) || !event.etag || existing.has(tag.night) ||
          event.attendees?.length || event.recurrence || event.recurringEventId) throw Error("Unsafe calendar event");
      existing.set(tag.night, event);
    }
    if (!page.nextPageToken) break;
    query.set("pageToken", page.nextPageToken);
  } while (true);

  const changes: Change[] = [];
  function plan(key: string, night: Night | null) {
    const before = existing.get(key);
    if (!night) {
      if (before) changes.push({ key, action: "delete", id: before.id, before });
      return null;
    }
    const at = (hour: number) => ({ dateTime: new Date(night.start + hour * 3600000).toISOString(), timeZone: zone });
    // No durable Zoom host URL is stored. Never copy a registrant URL or a temporary Zoom token.
    const body = { summary: night.title, description: night.title, start: at(0), end: at(2),
      extendedProperties: { private: { owner, night: key } } };
    const id = before?.id ?? newId();
    if (!before) changes.push({ key, action: "create", id, body });
    else if (before.summary !== body.summary || before.description !== body.description ||
      Date.parse(before.start.dateTime) !== night.start || Date.parse(before.end.dateTime) !== night.start + 7200000) {
      changes.push({ key, action: "update", id, before, body });
    }
    return id;
  }

  async function write(method: "POST" | "PATCH" | "DELETE", id: string, body: Body | undefined, etag: string | undefined, timeout: AbortSignal) {
    const insert = method === "POST";
    const response = await send(base + (insert ? "" : "/" + id) + "?sendUpdates=none", {
      method, redirect: "error", cache: "no-store", signal: timeout,
      headers: { ...headers, "content-type": "application/json", ...(etag && { "if-match": etag }) },
      body: body && JSON.stringify(insert ? { ...body, id } : body),
    });
    if (!response.ok) throw Error("Calendar write failed");
    if (method === "DELETE") return;
    const event = await response.json();
    if (event.id !== id || !event.etag) throw Error("Unconfirmed calendar write");
    return String(event.etag);
  }

  // Google and Postgres cannot share a transaction. Finish Calendar first, undo confirmed
  // edits on failure and reconcile by private key next run even after a lost response.
  async function apply(commit: () => Promise<void>) {
    const undo: ((timeout: AbortSignal) => Promise<unknown>)[] = [];
    try {
      for (const { id, before, body } of changes) {
        if (!before) {
          const tag = await write("POST", id, body, undefined, signal);
          undo.push(timeout => write("DELETE", id, undefined, tag, timeout));
        } else if (body) {
          const tag = await write("PATCH", id, body, before.etag, signal);
          undo.push(timeout => write("PATCH", id, fields(before), tag, timeout));
        } else {
          await write("DELETE", id, undefined, before.etag, signal);
          undo.push(timeout => write("POST", newId(), fields(before), undefined, timeout));
        }
      }
      await commit();
    } catch (error) {
      const timeout = AbortSignal.timeout(10_000);
      for (const revert of undo.reverse()) await revert(timeout).catch(() => undefined);
      throw error;
    }
  }
  return { plan, changes, apply };
}
