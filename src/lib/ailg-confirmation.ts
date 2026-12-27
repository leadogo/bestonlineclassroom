export const confirmation = "https://bookmoreshowings.com/call-confirmed/ailg-live";

// iClosed posts the destination to its parent. Keep the call details for the
// confirmation page, but never allow a different origin or path.
export function confirmationUrl(value: unknown) {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || url.origin + url.pathname !== confirmation) return null;
  return confirmation + url.search;
}
