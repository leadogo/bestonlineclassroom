export const confirmation = "https://bookmoreshowings.com/call-confirmed/challenge";

// Check the raw address before URL normalization. iClosed may omit the
// original UTMs on redirect, so restore only the calendar's validated day.
export function confirmationUrl(value: unknown, term?: string | null) {
  if (typeof value !== "string" || value.split(/[?#]/, 1)[0] !== confirmation) return null;
  const url = new URL(value);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^(utm_|rid$|token$)/i.test(key)) url.searchParams.delete(key);
  }
  if (term === "d1" || term === "d2") {
    url.searchParams.set("utm_campaign", "challenge");
    url.searchParams.set("utm_term", term);
  }
  return url.href;
}
