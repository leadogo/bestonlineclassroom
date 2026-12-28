// Tonight's event, as the admin UI will one day enter it. Idempotent: re-running updates the same row and keeps
// whatever the upload script stored for the video. Run: npm run seed -- --event ailg-r
import { parseArgs } from "node:util";
import { db } from "../src/lib/db.ts";

const EVENTS: Record<string, Record<string, unknown>> = {
  "kai-r": {
    slug: "kai-r",
    title: "Katherine AI Masterclass",
    host_name: "William Kabrall",
    timezone: "America/New_York",
    start_time: "19:00",
    days: [], // OFF until William previews. Do not inherit AILG campaigns or reminders.
    tags: {},
    reminder_rules: [],
    autopilot: "off",
    katherine_enabled: false,
    kaitlyn_mode: "off",
    kaitlyn_facts: "Katherine AI Masterclass has no replay. The Get Katherine AI button opens checkout. Use only William’s approved knowledge for current product details. Refer unanswered questions to the team.",
    cta_at_seconds: 3711, // First checkout link at 1:12:15, minus 10:24.
    cta_hide_seconds: 5919, // William leaves the link up through his farewell.
    cta_label: "Get Katherine AI",
    cta_title: "Katherine AI",
    cta_subtitle: "Choose your payment option at checkout.",
    cta_href: "https://whop.com/checkout/plan_QjtHK0cjVcJfJ",
    end_url: "https://aiforagentsmasterclass.com/join-community-expired",
    chapters: [
      { at: 0, label: "Start" },
      { at: 482, label: "Who William is" },
      { at: 956, label: "Katherine AI call demo" },
      { at: 1249, label: "Three secrets to booking appointments" },
      { at: 2905, label: "What the setup includes" },
      { at: 3711, label: "Offer and next steps" },
      { at: 3758, label: "Q&A and payment options" },
    ],
  },
  "ailg-r": {
    slug: "ailg-r",
    title: "AI For Agents Masterclass",
    host_name: "William Kabrall",
    timezone: "America/New_York", // 7 PM Eastern year-round, pinned 1 Nov 2026
    start_time: "19:00",
    replay_opens_at: "22:00",
    cta_at_seconds: 4500, // 1:15:00
    cta_hide_seconds: 8259, // 2:17:39, as EasyWebinar was set
    cta_label: "Book your call",
    cta_href: "https://aiforagentsmasterclass.com/join-community",
    end_url: "https://aiforagentsmasterclass.com/join-community-expired",
    // Replay chapters (Jeremy, 2026-09-20: 5 to 7 big jumps with plain labels), placed from the transcript.
    chapters: [
      { at: 0, label: "Start" },
      { at: 300, label: "Who William is" },
      { at: 1620, label: "How the system works" },
      { at: 2040, label: "Live demo: the ad and the qualifunnel" },
      { at: 3180, label: "The AI appointment setter" },
      { at: 4500, label: "Offer and next steps" },
      { at: 5040, label: "Q&A and agent stories" },
    ],
    replay_hours: 72,
  },
};

const { values } = parseArgs({ options: { event: { type: "string", default: "ailg-r" } } });
const event = EVENTS[values.event!];
if (!event) throw new Error(`Unknown event ${values.event}; known: ${Object.keys(EVENTS).join(", ")}`);

const { data, error } = await db().from("events").upsert(event, { onConflict: "slug" }).select("id, slug, video_url, video_seconds, cta_at_seconds").single();
if (error) throw error;
console.log("event", data);
