// An event row as the room and the webhook read it, cached for a minute per slug so a burst of joiners at 5 PM
// costs one query. The admin UI (phase 2) will write these rows; tonight the seed script does.
import { recordedOff } from "./recorded-events.ts";
import { db } from "./db.ts";

// Narrow legacy selects cannot ask for a column before 059 is applied.
// Exclude the reserved slugs too, including while the live switch is off.
const liveSlugs = ["ailg-l", "kai-live", "challenge"];
export const LIVE_SLUG_FILTER = "(" + liveSlugs.join(",") + ")";
export function roomEvent(event: { slug: string; join_mode?: string | null }) {
  return event.join_mode !== "zoom" && !liveSlugs.includes(event.slug);
}

/** Public entry points and scheduled jobs. Admin and authorized previews still need the row. */
export function scheduledRoomEvent(event: { slug: string; join_mode?: string | null; days?: number[] | null }) {
  return roomEvent(event) && !recordedOff(event);
}

export type EventRow = {
  join_mode?: "room" | "zoom" | null;
  id: string;
  slug: string;
  title: string;
  host_name: string;
  host_avatar_url: string | null;
  host_tagline: string | null;
  timezone: string;
  start_time: string;
  video_url: string | null;
  video_seconds: number | null;
  cta_at_seconds: number | null;
  cta_hide_seconds: number | null;
  cta_label: string | null;
  cta_href: string | null;
  cta_title: string | null;
  cta_subtitle: string | null;
  cta_icon_url: string | null;
  cta_strip_icon_url: string | null;
  artwork_url: string | null;
  captions_url: string | null;
  captions_offset_seconds: number | string | null;
  poster_url: string | null;
  end_url: string;
  simulated_names: string[];
  logo_url: string | null;
  icon_url: string | null;
  chapters: Array<{ at: number; label: string }>;
  replay_hours: number;
  /** "HH:MM:SS" local, or null = when the session ends. */
  replay_opens_at: string | null;
  katherine_enabled: boolean;
  open_link_field: "name" | "email";
  open_link_email_since: string | null;
  people_curve_enabled: boolean;
  belief_phrases: string[];
  prompts: Array<{ minute: number; text: string }>;
  /** Kaitlyn from William's Team (kaitlyn.ts): off | shadow | assisted | auto, and the fact sheet she may quote. */
  kaitlyn_mode: "off" | "shadow" | "assisted" | "auto";
  kaitlyn_facts: string | null;
  /** Autopilot (SPEC-kaitlyn-autopilot.md): auto | on | off; and the last local date the 9 AM knowledge digest went out. */
  autopilot: "auto" | "on" | "off";
  kaitlyn_digest_on: string | null;
  /** Tonight's class by minute, for Kaitlyn (SPEC-kaitlyn-transcript.md, B): generated from the transcript, editable on Settings. */
  outline: string | null;
  cta_prompt_minutes: number[];
  testimonials_from_seconds: number | null;
  replay_copy: Record<string, unknown>;
  tags: Record<string, string>;
  reminder_rules: Array<{ key: string; minutes_before: number; subject: string; body: string }>;
  days: number[];
  confirmation: { subject?: string; body?: string; footer?: boolean };
};

const TTL_MS = 60_000;
const cache = new Map<string, { at: number; row: EventRow | null }>();

export function forgetEvent(slug: string): void {
  cache.delete(slug);
}

export async function getEvent(slug: string): Promise<EventRow | null> {
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.row;
  const { data, error } = await db().from("events").select("*").eq("slug", slug).maybeSingle();
  if (error) throw error;
  const row = data && roomEvent(data) ? data as EventRow : null;
  cache.set(slug, { at: Date.now(), row });
  return row;
}
