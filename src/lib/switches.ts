// Classroom server switch catalogue. Only the exact string "1" opts in.
export const switches = {
  challenge_live_enabled: {
    default: false,
    effect: "Allow two-day Challenge registration, Zoom retries, branded links, calendar and survey.",
  },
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
