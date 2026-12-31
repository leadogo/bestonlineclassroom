// Classroom server switch catalogue. Only the exact string "1" opts in.
export const switches = {
  silent_recording_registration_enabled: { default: false, effect: "Reserve undated recording seats and enable personal invitations." },
  live_sends_enabled: { default: false, effect: "Allow confirmed live link sends." },
} as const;
