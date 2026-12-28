// Empty days historically means daily. Only the encore uses it as a launch switch.
export const KAI_R = "kai-r";
export function recordedOff(event: { slug: string; days?: number[] | null }) {
  return event.slug === KAI_R && !event.days?.length;
}

// replay_hours = 0 means unlimited. The encore never has a replay, even once scheduled.
export function hasReplay(slug: string) {
  return slug !== KAI_R;
}

export function forcedPreview(at: string, key: string, team: boolean) {
  return /^\d+$/.test(at) && (team || Boolean(process.env.PREVIEW_KEY && key === process.env.PREVIEW_KEY));
}
