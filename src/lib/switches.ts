// Classroom server switch catalogue. Only the exact string "1" opts in.
export const switches = {
  live_sends_enabled: { default: false, effect: "Allow confirmed live link sends." },
} as const;
