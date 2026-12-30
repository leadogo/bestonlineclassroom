// Everything the room page hands the browser, computed once on the server: the state and the instants (so the
// phone's clock never decides the offset), the video, the finished CTA link, the names for the people panel.
// A preview (`?at=<seconds>` with `key=<PREVIEW_KEY>` or a signed-in team member) forces the live state there.
import { encoreCheckout, forcedPreview, KAI_R } from "./recorded-events.ts";
import { fourZones, isBlackoutNow, nextSession, roomState, scheduleOf, type Session } from "./daily-schedule.ts";
import { ctaHref } from "./cta.ts";
import type { EventRow } from "./events.ts";
import type { Registrant } from "./attendees.ts";
import { cleanParams, toQuery } from "./params.ts";

export type RoomProps = {
  token: string;
  registrantId: string;
  firstName: string;
  eventSlug: string;
  title: string;
  hostName: string;
  host: { avatarUrl: string | null; tagline: string | null };
  logoUrl: string | null;
  iconUrl: string | null;
  state: "countdown" | "live";
  /** ms since epoch */
  startsAt: number;
  endsAt: number;
  serverNow: number;
  video: { available: boolean; seconds: number };
  cta: { at: number; hide: number; label: string; href: string; title: string; subtitle: string; iconUrl: string | null; stripIconUrl: string | null } | null;
  artworkUrl: string | null;
  posterUrl: string | null;
  captions: boolean;
  endUrl: string;
  params: Record<string, string>;
  simulatedNames: string[];
  /** The People-tab crowd thins over the session when the event's switch is on (lib/crowd.ts). */
  crowd: { curve: boolean; pitchAt: number | null; seconds: number };
  sessionDate: string;
  preview: boolean;
  zones: Array<[string, string]>;
};

/** `rejoinDate` is set when an old link is used for a later session: the caller moves the registrant to that date. */
export type RoomOutcome = { kind: "room"; props: RoomProps; rejoinDate?: string } | { kind: "ended"; to: string } | { kind: "holiday"; next: Session };

/** A link is good for as long as the webinar runs: an old session's link joins the session running now, or waits for the next one. The end page only within a day of the person's own session. */
const REJOIN_AFTER_MS = 24 * 3600_000;

export function buildRoom(event: EventRow, r: Registrant, sp: Record<string, string | string[] | undefined>, now = new Date(), opts: { team?: boolean; offDays?: readonly string[] } = {}): RoomOutcome {
  const params = cleanParams(sp);
  const one = (k: string) => (Array.isArray(sp[k]) ? (sp[k] as string[])[0] : (sp[k] as string | undefined)) ?? "";
  const schedule = scheduleOf(event, opts.offDays);
  const seconds = event.video_seconds ?? 0;
  const preview = forcedPreview(one("at"), one("key"), Boolean(opts.team));

  // Holiday blackout is keyed on today's Eastern date and runs before rejoin, so a visit never rewrites session_date.
  if (isBlackoutNow(now, opts.offDays)) return { kind: "holiday", next: nextSession(schedule, now) };

  let rs = roomState(schedule, now, r.session_date);
  let rejoinDate: string | undefined;
  if (rs.state === "ended" && !preview) {
    const cur = roomState(schedule, now);
    if (cur.state === "live" || now.getTime() >= rs.session.end.getTime() + REJOIN_AFTER_MS) {
      rs = cur;
      rejoinDate = cur.session.date;
    }
  }
  const exit = (start: number) => event.slug === KAI_R ? encoreCheckout(start) : withParams(event.end_url, params);
  let state: "countdown" | "live";
  let startsAt: number;
  if (preview) {
    state = "live";
    startsAt = now.getTime() - Math.min(Number(one("at")), Math.max(seconds - 1, 0)) * 1000;
  } else {
    if (rs.state === "ended") return { kind: "ended", to: exit(rs.session.start.getTime()) };
    state = rs.state;
    startsAt = rs.session.start.getTime();
  }
  const endsAt = startsAt + seconds * 1000;
  const cta =
    event.cta_href && event.cta_at_seconds !== null
      ? {
          at: event.cta_at_seconds,
          hide: event.cta_hide_seconds ?? seconds,
          label: event.cta_label ?? "Book your call",
          title: event.cta_title || "Ready to take the next step?",
          subtitle: event.cta_subtitle || `Pick a time with ${event.host_name.split(" ")[0]}’s team. It takes two minutes.`,
          iconUrl: event.cta_icon_url ?? null,
          stripIconUrl: event.cta_strip_icon_url ?? event.cta_icon_url ?? null,
          // Anchor the encore offer to the room clock without forwarding personal or inbound fields.
          href: event.slug === KAI_R
            ? encoreCheckout(startsAt)
            : ctaHref(event.cta_href,
              { first_name: r.first_name, email: r.email, phone: r.phone, rid: r.id }, { ...params, via: "room" }),
        }
      : null;
  return {
    kind: "room",
    rejoinDate,
    props: {
      token: r.token,
      registrantId: r.id,
      firstName: r.first_name,
      eventSlug: event.slug,
      title: event.title,
      hostName: event.host_name,
      host: { avatarUrl: event.host_avatar_url ?? null, tagline: event.host_tagline ?? null },
      artworkUrl: event.artwork_url ?? event.icon_url ?? null,
      posterUrl: event.poster_url ?? null,
      // Captions are off for now (2026-09-21, William: the transcript timing is too far off to show live).
      captions: false,
      logoUrl: event.logo_url,
      iconUrl: event.icon_url,
      state,
      startsAt,
      endsAt,
      serverNow: now.getTime(),
      video: { available: Boolean(event.video_url), seconds },
      cta,
      endUrl: exit(startsAt),
      params,
      simulatedNames: event.simulated_names ?? [],
      crowd: { curve: Boolean(event.people_curve_enabled), pitchAt: event.cta_at_seconds ?? null, seconds },
      sessionDate: rejoinDate ?? r.session_date,
      preview,
      zones: fourZones(rs.session),
    },
  };
}

function withParams(url: string, params: Record<string, string>): string {
  const q = toQuery(params);
  if (!q) return url;
  return url.includes("?") ? `${url}&${q.slice(1)}` : `${url}${q}`;
}
