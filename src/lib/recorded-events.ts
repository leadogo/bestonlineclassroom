import { withQuery } from "./params.ts";

export const KAI_R = "kai-r";

// replay_hours = 0 means unlimited. The encore never has a replay, even once scheduled.
export function hasReplay(slug: string) {
  return slug !== KAI_R;
}

export function forcedPreview(at: string, key: string, team: boolean) {
  return /^\d+$/.test(at) && (team || Boolean(process.env.PREVIEW_KEY && key === process.env.PREVIEW_KEY));
}

// Never carry a viewer's inbound source, identity or timestamp into the encore offer.
export const ENCORE_CHECKOUT = "https://thefuturerealestateagent.com/katherine/checkout?src=encore";

export function encoreCheckout(startsAt: number) {
  return withQuery(ENCORE_CHECKOUT, { session_start: String(startsAt) });
}

export function chatLink(event: { slug: string; cta_href: string | null }, start: Date | undefined,
  person?: { first_name: string; registrant_id: string }): string | null {
  if (!event.cta_href) return null;
  if (event.slug === KAI_R) return start ? encoreCheckout(start.getTime()) : null;
  try {
    return withQuery(event.cta_href, { src: "chat", ...(person ? { iclosedName: person.first_name, rid: person.registrant_id } : {}) });
  } catch {
    return null;
  }
}

export function arrivalCopy(slug: string) {
  return slug === KAI_R ? "join the recording in progress" : "join at the live minute";
}
