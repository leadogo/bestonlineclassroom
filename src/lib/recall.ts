import type { SupabaseClient } from "@supabase/supabase-js";
import { UUID_RE } from "./registrants.ts";

export type Env = Record<string, string | undefined>;

export function signingKey(env: Env) {
  const secret = env.RECALL_WEBHOOK_SECRET ?? "";
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return null;
  const bytes = Buffer.from(secret.slice(6), "base64");
  return bytes.length >= 16 ? bytes : null;
}

export function recallReady(env: Env, remove = false) {
  return (remove || env.kaitlyn_zoom_enabled === "1") && !!env.RECALL_API_KEY?.trim()
    && /^(us-east-1|us-west-2|eu-central-1|ap-northeast-1)$/.test(env.RECALL_REGION ?? "us-east-1");
}

export function recall(env: Env, send = fetch) {
  const simulated = send !== fetch;
  const testing = process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === "test" || process.env.GITHUB_ACTIONS
    || (process.env.CI && process.env.VERCEL_ENV !== "production");
  if (!recallReady(env, true) || (simulated && (process.env.NODE_ENV === "production" || env.NODE_ENV === "production"))
    || (!simulated && testing)) {
    throw Error("Recall unavailable");
  }
  const request = async (path: string, method: string, body?: object) => {
    if (env.kaitlyn_zoom_enabled !== "1" && !path.endsWith("/leave_call/")) throw Error("Recall disabled");
    const response = await send(`https://${env.RECALL_REGION ?? "us-east-1"}.recall.ai/api/v1/bot/${path}`, {
      method, redirect: "error", signal: AbortSignal.timeout(5000), cache: "no-store",
      headers: { Authorization: "Token " + env.RECALL_API_KEY, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw Error("Recall request failed");
    return response;
  };
  function path(id: string) {
    if (!UUID_RE.test(id)) throw Error("Invalid bot");
    return id + "/";
  }
  return {
    prepareJoin(webinar: string) {
      const url = new URL(JSON.parse(env.RECALL_PANELIST_URLS ?? "{}")[webinar]);
      if (url.protocol !== "https:" || !/(^|\.)zoom\.us$/.test(url.hostname) || url.username || url.password
        || !["/w/" + webinar, "/j/" + webinar].includes(url.pathname) || !url.searchParams.get("tk")
        || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(env.RECALL_ZOOM_EMAIL ?? "")) throw Error("Missing panelist invitation");
      const endpoint = new URL("/api/webhooks/recall", env.NEXT_PUBLIC_APP_URL ?? "https://bestonlineclassroom.com");
      if (!signingKey(env) || endpoint.protocol !== "https:" || endpoint.username || endpoint.password
        || !/^\d+\.\d+$/.test(env.KAITLYN_ZOOM_DESK_TS ?? "")) throw Error("Zoom chat not configured");
      const payload = {
        meeting_url: url.href, bot_name: "Kaitlyn", zoom: { user_email: env.RECALL_ZOOM_EMAIL },
        recording_config: {
          participant_events: {}, retention: null, video_mixed_mp4: null,
          realtime_endpoints: [{ type: "webhook", url: endpoint.href, events: ["participant_events.chat_message"] }],
        },
      };
      return async () => {
        const result = await request("", "POST", payload);
        const { id } = await result.json();
        if (typeof id !== "string" || !UUID_RE.test(id)) throw Error("Invalid bot");
        return id;
      };
    },
    async status(id: string) {
      const result = await (await request(path(id), "GET")).json();
      return result.status_changes?.at(-1)?.code as string | undefined;
    },
    leave: (id: string) => request(path(id) + "leave_call/", "POST"),
    post: (id: string, message: string) => request(path(id) + "send_chat_message/", "POST", { to: "everyone", message }),
  };
}

// Reserve before posting. A timeout is ambiguous, so never replay that key.
export async function postOnce(db: SupabaseClient, api: ReturnType<typeof recall>, bot_id: string, key: string, message: string) {
  const posts = () => db.from("kaitlyn_zoom_posts");
  const claim = await posts().insert({ bot_id, key, message });
  if (claim.error) throw Error("Cannot reserve Zoom post");
  await api.post(bot_id, message);
  const saved = await posts().update({ posted_at: new Date().toISOString() }).eq("bot_id", bot_id).eq("key", key);
  if (saved.error) console.error("[kaitlyn-zoom] post log unconfirmed");
}
