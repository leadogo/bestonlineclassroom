import type { SupabaseClient } from "@supabase/supabase-js";

type Claim = { id: string; email: string; first_name: string; last_name?: string | null; webinar: string; occurrence: string; retry: boolean; lease: string; recovery_cursor?: string | null };
type Link = { zoom_registrant_id: string; zoom_join_url: string };
export type ZoomClient = (claim: Claim & { fallbackLastName?: string }, signal: AbortSignal, reserve: () => Promise<boolean>, checkpoint: (cursor: string | null) => Promise<boolean>) => Promise<Link | { retryAt: string } | null>;

export function validZoomUrl(url: unknown): url is string {
  if (typeof url !== "string" || !URL.canParse(url) || /[\s\\]/.test(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && !u.username && !u.password && !u.port && /(^|\.)zoom\.us$/.test(u.hostname);
}

function link(id: unknown, url: unknown): Link | null {
  if (typeof id !== "string" || !id || !validZoomUrl(url)) return null;
  return { zoom_registrant_id: id, zoom_join_url: url };
}

// Both registration and read-only reports use the same server-to-server grant.
export function zoomAuth(env: Record<string, string | undefined>, send: typeof fetch, required: string[] = []) {
  const { ZOOM_ACCOUNT_ID, ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET } = env;
  if (!ZOOM_ACCOUNT_ID || !ZOOM_CLIENT_ID || !ZOOM_CLIENT_SECRET) return null;
  const basic = Buffer.from(ZOOM_CLIENT_ID + ":" + ZOOM_CLIENT_SECRET).toString("base64");
  return async (signal: AbortSignal) => {
    const options = { signal, redirect: "error", cache: "no-store" } as const;
    const auth = await send("https://zoom.us/oauth/token", {
      ...options, method: "POST", headers: { authorization: "Basic " + basic },
      body: new URLSearchParams({ grant_type: "account_credentials", account_id: ZOOM_ACCOUNT_ID }),
    });
    if (!auth.ok) { await zoomFailure(auth); return null; }
    const { access_token, scope } = await auth.json();
    if (required.some(s => !String(scope).split(" ").includes(s))) return null;
    if (!access_token || typeof access_token !== "string") return null;
    return { ...options, headers: { authorization: "Bearer " + access_token, "content-type": "application/json" } };
  };
}

// No credentials means no outbound call and no attempt spent. Tests inject a fake.
export function zoomClient(env: Record<string, string | undefined> = process.env, send = fetch): ZoomClient | null {
  const authorize = zoomAuth(env, send);
  if (!authorize) return null;
  return async ({ webinar, occurrence, email, first_name, last_name, fallbackLastName, retry, recovery_cursor }, signal, reserve, checkpoint) => {
    if (!/^\d+$/.test(webinar) || !/^\d+$/.test(occurrence)) return null;
    const options = await authorize(signal);
    if (!options) return null;
    const endpoint = "https://api.zoom.us/v2/webinars/" + webinar + "/registrants";
    if (retry) {
      // A timed-out POST may have succeeded. Recover its personal URL before
      // trying another POST. An inconclusive lookup stays pending.
      const params = new URLSearchParams({ occurrence_id: occurrence, status: "approved", page_size: "300" });
      if (recovery_cursor) params.set("next_page_token", recovery_cursor);
      // Checkpoint every completed page under our lease. The next worker can
      // resume even if the following fetch hangs until the deadline.
      for (let pages = 1; ; pages++) {
        const res = await send(endpoint + "?" + params, options);
        if (!res.ok) {
          await zoomFailure(res);
          // Restart an expired cursor on a fresh run. Never POST on a failed search.
          if (res.status === 400 && params.has("next_page_token")) await checkpoint(null);
          return null;
        }
        const page = await res.json();
        if (!Array.isArray(page.registrants)) return null;
        for (const row of page.registrants) {
          if (row.email?.toLowerCase() === email) return link(row.id, row.join_url);
        }
        if (!page.next_page_token) {
          if (params.has("next_page_token") && !await checkpoint(null)) return null;
          break;
        }
        if (typeof page.next_page_token !== "string" || !await checkpoint(page.next_page_token)) return null;
        if (pages >= 5 || signal.aborted) return null;
        params.set("next_page_token", page.next_page_token);
      }
    }
    if (!await reserve() || signal.aborted) return null;
    // Live stores a single name. Only split a supplied full name for Zoom.
    const [given, ...rest] = first_name.trim().split(/\s+/);
    const surname = last_name?.trim();
    const registrant = { email, first_name: surname ? first_name.trim() : given, last_name: surname || rest.join(" ") || fallbackLastName };
    const res = await send(endpoint + "?occurrence_ids=" + occurrence, {
      ...options, method: "POST", body: JSON.stringify(registrant),
    });
    if (!res.ok) return zoomFailure(res);
    const row = await res.json();
    return link(row.registrant_id, row.join_url);
  };
}

// Count claim, authentication, Zoom and persistence against one request budget.
// A row is pending until both private fields have been committed together.
export async function tryZoom(db: SupabaseClient, client: ZoomClient | null, id: string | null, budgetMs = 1500) {
  if (!client) return "empty";
  const controller = new AbortController();
  const { signal } = controller;
  async function run(register: ZoomClient) {
    // Katherine and Challenge require Last Name in Zoom. Use the VIP Guest
    // fallback only for their outbound requests, including cron and join retries.
    async function lookup(name: string, fallbackLastName?: string) {
      const { data, error } = await db.rpc(name, { p_id: id }).abortSignal(signal).maybeSingle<Claim>();
      return { data: data && { ...data, fallbackLastName }, error };
    }
    let claim = await lookup("claim_live_zoom");
    if (!claim.error && !claim.data) claim = await lookup("kai_claim_live_zoom", "Guest");
    if (!claim.error && !claim.data) claim = await lookup("challenge_claim_live_zoom", "Guest");
    if (claim.error) return "error" as const;
    if (!claim.data) return "empty" as const;
    const { id: seat, lease } = claim.data;
    const link = await register(claim.data, signal, async () => {
      const result = await db.rpc("reserve_zoom_post", { p_id: seat, p_lease: lease }).abortSignal(signal);
      return !result.error && result.data === true;
    }, async cursor => {
      const result = await db.from("registrants").update({ zoom_recovery_cursor: cursor })
        .eq("id", seat).eq("zoom_retry_at", lease).is("zoom_join_url", null).select("id").abortSignal(signal).maybeSingle();
      return !!result.data && !result.error;
    });
    if (link && "retryAt" in link) {
      await db.from("registrants").update({ zoom_retry_at: link.retryAt })
        .eq("id", seat).eq("zoom_retry_at", lease).is("zoom_join_url", null).abortSignal(signal);
      return "pending" as const;
    }
    if (!link || signal.aborted) return "pending" as const;
    const saved = await db.from("registrants").update({ ...link, zoom_retry_at: null, zoom_recovery_cursor: null })
      .eq("id", seat).eq("zoom_retry_at", lease).is("zoom_join_url", null).select("id").abortSignal(signal).maybeSingle();
    return saved.data && !saved.error ? "ready" as const : "pending" as const;
  }
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<"pending">(resolve => {
    timer = setTimeout(() => { resolve("pending"); controller.abort(); }, budgetMs);
  });
  try {
    return await Promise.race([run(client), timeout]);
  } catch {
    // No provider body, URL or identity in logs or errors.
    return "pending";
  } finally {
    clearTimeout(timer!);
  }
}

// Error messages can contain an email. Only a numeric provider code is safe
// to include alongside the HTTP status, even when Zoom returns a string.
async function zoomFailure(response: Response) {
  const body = await response.json().catch(() => null);
  const code = body?.code;
  const numeric = (typeof code === "number" || typeof code === "string") && /^-?\d{1,9}$/.test(String(code));
  console.warn(`[zoom] ${response.status}${numeric ? " code=" + code : ""}`);
  if (response.status !== 429) return null;

  // Daily registrant limits reset at midnight UTC. A generic throttle keeps
  // at least the normal five-minute backoff.
  const now = Date.now();
  const daily = response.headers.get("x-ratelimit-type")?.toLowerCase() === "daily"
    || (typeof body?.message === "string" && /daily (?:rate )?limit|per day/i.test(body.message));
  const retryAfter = response.headers.get("retry-after") ?? "";
  const hint = /^\d+$/.test(retryAfter) ? now + Number(retryAfter) * 1000 : Date.parse(retryAfter);
  const reset = daily ? new Date(now).setUTCHours(24, 0, 0, 0) : 0;
  return { retryAt: new Date(Math.max(now + 5 * 60_000, reset, Number.isFinite(hint) ? hint : 0)).toISOString() };
}
