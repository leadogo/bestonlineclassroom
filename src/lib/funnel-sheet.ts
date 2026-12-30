import { zoned } from "./tz.ts";

export const zone = "America/New_York";
export const names = {
  "AILG Live": { slug: "ailg-l", session: null },
  "Katherine AI Live": { slug: "kai-live", session: null },
  "AI Realtor Challenge, Day 1": { slug: "challenge", session: "d1" },
  "AI Realtor Challenge, Day 2": { slug: "challenge", session: "d2" },
} as const;
export type Title = keyof typeof names;
export type Status = "On" | "Vacation" | "Moved";
export type Night = { title: Title; date: string; status: Status; start: number };
export type Env = Record<string, string | undefined>;
type Cells = (string | number | boolean)[][];

const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

// UNFORMATTED_VALUE returns real Sheets dates as serial days, independent of locale.
function dateOf(value: unknown) {
  let date = typeof value === "number" && Number.isInteger(value)
    ? new Date((value - 25569) * 86400000).toISOString().slice(0, 10) : String(value).trim();
  // Parse text as calendar dates without using the server's local timezone.
  const text = /^(?:(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat),\s+)?([a-z]{3})\s+(\d{1,2}),\s+(202[67])$/i.exec(date);
  if (text) {
    const month = months.indexOf(text[1].toLowerCase()) + 1;
    date = `${text[3]}-${String(month).padStart(2, "0")}-${text[2].padStart(2, "0")}`;
  }
  if (!/^202[67]-\d\d-\d\d$/.test(date) || new Date(date).toISOString().slice(0, 10) !== date) {
    throw Error("Invalid date");
  }
  return date;
}

function rows(values: Cells, headers: Record<string, number | null>) {
  const start = values.findIndex(row => Object.entries(headers).every(([key, index]) =>
    index == null ? row.includes(key) : row[index] === key));
  if (start < 0) throw Error("Missing header");
  // Keep gaps inside the block. A cleared row must fail date validation, since
  // dropping it here would turn a blank row into a deliberate removal.
  const rows = values.slice(start + 1);
  while (rows.length && rows[rows.length - 1].every(cell => !String(cell).trim())) rows.pop();
  if (!rows.length) throw Error("Empty tab");
  return { header: values[start], rows };
}

export function parseSheet(live: Cells, daily: Cells, now: number) {
  const events = rows(live, { Date: 0, Event: 2, Status: 5 });
  const plan = rows(daily, { Date: null, "AILG-R webinar": null });
  const column = (name: string) => {
    const i = plan.header.indexOf(name);
    if (i !== plan.header.lastIndexOf(name)) throw Error("Duplicate header");
    return i;
  };
  const dateColumn = column("Date"), webinar = column("AILG-R webinar");
  const days = new Map<string, boolean>();
  for (const row of plan.rows) {
    const date = dateOf(row[dateColumn]);
    const value = String(row[webinar]).trim();
    if (days.has(date) || (value !== "On" && value !== "Off")) throw Error("Invalid daily plan");
    days.set(date, value === "Off");
  }
  const nights = new Map<string, Night>();
  for (const row of events.rows) {
    const date = dateOf(row[0]);
    const [year, month, day] = date.split("-").map(Number);
    const start = +zoned(year, month, day, 19, 0, zone);
    if (start <= now) continue;
    const title = String(row[2]).trim() as Title;
    const word = /^(On|Vacation|Moved|Skipped)\b/i.exec(String(row[5]).trim())?.[1].toLowerCase();
    if (year !== 2027 || !Object.hasOwn(names, title) || !word) {
      throw Error("Invalid live event");
    }
    const key = names[title].slug + "/" + date;
    if (nights.has(key)) throw Error("Duplicate live event");
    const status = word === "on" ? "On" : word === "moved" ? "Moved" : "Vacation";
    nights.set(key, { date, title, start, status });
  }
  if (!nights.size) throw Error("No upcoming live events");
  return { nights, days, seen: events.rows.length + days.size };
}

export async function googleAccess(env: Env, send: typeof fetch, signal: AbortSignal) {
  const { DIRECTORY_CLIENT_ID: client_id, DIRECTORY_CLIENT_SECRET: client_secret, DIRECTORY_REFRESH_TOKEN: refresh_token } = env;
  if (!client_id || !client_secret || !refresh_token) throw Error("Missing credentials");
  const auth = await send("https://oauth2.googleapis.com/token", {
    signal, cache: "no-store", redirect: "error", method: "POST",
    body: new URLSearchParams({ grant_type: "refresh_token", client_id, client_secret, refresh_token }),
  });
  const token = auth.ok && (await auth.json()).access_token;
  if (typeof token !== "string" || !token) throw Error("Google authentication failed");
  return { authorization: "Bearer " + token };
}

export async function readSheet(id: string, headers: { authorization: string }, send: typeof fetch, signal: AbortSignal, now: number) {
  if (!/^[\w-]+$/.test(id)) throw Error("Invalid sheet");
  const query = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE" });
  query.append("ranges", "'Live Events 2027'!A:F");
  query.append("ranges", "'Daily Plan'!A3:ZZ373");
  const res = await send("https://sheets.googleapis.com/v4/spreadsheets/" + id + "/values:batchGet?" + query,
    { headers, signal, cache: "no-store", redirect: "error" });
  if (!res.ok) throw Error("Sheet unavailable");
  const { valueRanges } = await res.json();
  return parseSheet(valueRanges[0].values, valueRanges[1].values, now);
}
