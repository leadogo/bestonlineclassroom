export const confirmation = "https://bookmoreshowings.com/call-confirmed/ailg-live";
const www = confirmation.replace("https://", "https://www.");
const destinations = new Set([confirmation, confirmation + "/", www, www + "/"]);

// Match the address before URL normalization. Preserve the iClosed call details
// but always take the parent window to our canonical confirmation page.
export function confirmationUrl(value: unknown) {
  if (typeof value !== "string" || !destinations.has(value.split(/[?#]/, 1)[0])) return null;
  return confirmation + new URL(value).search;
}
