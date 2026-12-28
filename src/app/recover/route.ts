import { privateHeaders } from "@/lib/live-links";

// Public join pages do not authorize recovery emails.
export function POST() {
  return new Response("Not Found", { status: 404, headers: privateHeaders });
}
