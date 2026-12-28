// Classroom server switch catalogue. Only the exact string "1" opts in.
export const switches = {
  kaitlyn_zoom_enabled: { default: false, effect: "Join live Zoom webinars as Kaitlyn and operate public chat." },
  challenge_live_enabled: {
    default: false,
    effect: "Allow two-day Challenge registration, Zoom retries, branded links, calendar and survey.",
  },
  live_control_enabled: { default: false, effect: "Allow admin previews of live session controls." },
  live_sends_enabled: { default: false, effect: "Allow confirmed live link sends." },
  kai_control_enabled: { default: false, effect: "Allow the Katherine AI Live control page and actions." },
  kai_live_enabled: {
    default: false,
    effect: "Allow Katherine AI Live registration, Zoom retries, personal links, calendar and survey alongside AILG Live.",
  },
} as const;

export function kaiLiveEnabled(env: Record<string, string | undefined> = process.env) {
  return env.kai_live_enabled === undefined ? switches.kai_live_enabled.default : env.kai_live_enabled === "1";
}

export function challengeLiveEnabled(env: Record<string, string | undefined> = process.env) {
  return env.challenge_live_enabled === undefined ? switches.challenge_live_enabled.default : env.challenge_live_enabled === "1";
}

export function kaiControlEnabled(env: Record<string, string | undefined> = process.env) {
  return env.kai_control_enabled === undefined ? switches.kai_control_enabled.default : env.kai_control_enabled === "1";
}
