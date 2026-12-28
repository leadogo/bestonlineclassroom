// Loads the simulated chat for an event from EasyWebinar CSV or the Dec 2 Zoom export and sets the simulated attendee names from it.
// Replaces what was there. Run: npm run import:chat -- --event ailg-r --file "~/Downloads/chat.csv"
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { db } from "../src/lib/db.ts";
import { distinctNames, parseChatCsv } from "../src/lib/csv.ts";
import { parseZoomChat } from "../src/lib/zoom-chat.ts";

const { values } = parseArgs({ options: { event: { type: "string", default: "ailg-r" }, file: { type: "string" }, "dry-run": { type: "boolean" } } });
if (!values.file) throw new Error("--file <csv or txt> is required");

const zoom = values.event === "kai-r";
if (zoom && !/\.txt$/i.test(values.file)) throw new Error("Use --event kai-r for the Zoom TXT export only");
const text = readFileSync(values.file.replace(/^~/, process.env.HOME ?? ""), "utf8");
// Zoom meeting time leads the recording by 11:16 (first payment link 1:23:32 vs audio 1:12:16).
const parsed = zoom ? parseZoomChat(text, 676 + 624, 5919) : null;
const rows = parsed?.rows ?? parseChatCsv(text);
const names = distinctNames(rows);
if (rows.length === 0) throw new Error("No messages parsed");

if (values["dry-run"]) {
  console.log(JSON.stringify({ event: values.event, kept: rows.length, names: names.length, dropped: parsed?.dropped }, null, 2));
  for (const row of rows) console.log(row.offset_seconds, row.name, row.body);
  process.exit(0);
}

const { data: event, error: e1 } = await db().from("events").select("id").eq("slug", values.event!).single();
if (e1 || !event) throw e1 ?? new Error("event not found; run the seed first");

const { error: e2 } = await db().from("simulated_messages").delete().eq("event_id", event.id);
if (e2) throw e2;
for (let i = 0; i < rows.length; i += 500) {
  const { error } = await db().from("simulated_messages").insert(rows.slice(i, i + 500).map((r) => ({ event_id: event.id, ...r })));
  if (error) throw error;
}
const { error: e3 } = await db().from("events").update({ simulated_names: names }).eq("id", event.id);
if (e3) throw e3;

const last = rows[rows.length - 1];
console.log(`imported ${rows.length} messages, ${names.length} names; last at ${Math.floor(last.offset_seconds / 60)}m${last.offset_seconds % 60}s`);
