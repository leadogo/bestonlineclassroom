// Tonight's class by minute (SPEC-kaitlyn-transcript.md, B): one model call over the event's transcript (the room's
// captions VTT) that writes 10 to 15 lines of "minute N: what he covers", printed and, with --write, stored in
// events.outline for Kaitlyn's prompt. Edit the result on the event's Settings page.
// Run: npm run outline -- --event ailg-r [--write]. Effort low: the model otherwise spends the whole output budget thinking over a 55k-token transcript.
import { parseArgs } from "node:util";
import { parseVtt } from "../src/lib/captions.ts";
import { db } from "../src/lib/db.ts";
import { tidy } from "../src/lib/humanize.ts";

const { values } = parseArgs({ options: { event: { type: "string", default: "ailg-r" }, write: { type: "boolean", default: false } } });
const MODEL = process.env.KAITLYN_MODEL ?? "claude-sonnet-5-5";
const KEY = process.env.ANTHROPIC_API_KEY ?? "";
if (!KEY) throw new Error("ANTHROPIC_API_KEY is required");

const ev = (await db().from("events").select("id, slug, title, captions_url, video_seconds").eq("slug", values.event!).maybeSingle()).data;
if (!ev?.captions_url) throw new Error(`${values.event}: no captions_url`);
const response = await fetch(ev.captions_url);
if (!response.ok) throw new Error(`Captions request failed: ${response.status}`);
const cues = parseVtt(await response.text());
if (!cues.length) throw new Error("the transcript is empty");
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const transcript = cues.map((c) => `[${mmss(c.start)}] ${c.text}`).join("\n");
const total = Math.floor(Number(ev.video_seconds ?? cues[cues.length - 1].end) / 60);

const SYSTEM = `You outline a recorded real estate webinar ("${ev.title}", William presenting) for Kaitlyn, the chat moderator, so she can tell someone "he gets to that around minute N". Write 10 to 15 lines, in order, covering the whole ${total}-minute class. Each line: "minute N: " then what he covers in that stretch, plain words, the specific things (tools, steps, examples, questions he answers), no marketing words, no dashes, under 160 characters. Mark where he asks the room to type something, where the offer starts, and where live Q&A starts. Nothing but the lines.`;
const res = await fetch("https://api.anthropic.com/v1/messages", {
  method: "POST",
  headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
  body: JSON.stringify({ model: MODEL, max_tokens: 16000, output_config: { effort: "low" }, system: SYSTEM, messages: [{ role: "user", content: `TRANSCRIPT (minute:second then the words)\n${transcript}` }] }),
  signal: AbortSignal.timeout(180_000),
});
if (!res.ok) throw new Error(`model ${res.status}: ${(await res.text()).slice(0, 300)}`);
const j = (await res.json()) as { content?: Array<{ type: string; text?: string }>; stop_reason?: string; usage?: unknown };
// One line per "minute N:" whatever the model's line breaks; the transcript spells Katherine the way Zoom heard it.
const outline = tidy((j.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("")).replace(/Catherine AI/g, "Katherine AI").split(/\s*(?=\bminute \d+:)/i).map((l) => l.trim()).filter((l) => /^minute \d+:/i.test(l)).join("\n");
if (!outline) throw new Error(`no outline lines in the answer: stop ${j.stop_reason}, content ${JSON.stringify(j.content).slice(0, 600)}, usage ${JSON.stringify(j.usage)}`);
console.log(outline);
if (values.write) {
  const { error } = await db().from("events").update({ outline }).eq("id", ev.id);
  if (error) throw error;
  console.log(`\nwritten to events.outline for ${ev.slug} (${outline.split("\n").length} lines)`);
} else console.log("\n(dry run: add --write to store it)");
