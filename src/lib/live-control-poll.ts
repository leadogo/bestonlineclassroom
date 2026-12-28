// A failed read backs off from the normal five-second interval. Exhaustion
// requires an explicit retry, even across tab visibility changes.
export function pollDelay(failures: number) {
  return failures >= 5 ? null : Math.min(60_000, 5000 * 2 ** failures);
}

export function pollRoom(visibility: Pick<Document, "hidden" | "addEventListener" | "removeEventListener">,
  refresh: () => Promise<"success" | "failed" | "stop">, stopped: () => void, initialDelay: number) {
  let failures = 0, disposed = false, busy = false;
  let timer: ReturnType<typeof setTimeout>;
  function schedule(delay: number) {
    clearTimeout(timer);
    if (!disposed && !visibility.hidden && !busy) timer = setTimeout(tick, delay);
  }
  async function tick() {
    if (disposed || visibility.hidden || busy) return;
    busy = true;
    const outcome = await refresh();
    busy = false;
    if (disposed) return;
    if (outcome === "stop") return cleanup();
    failures = outcome === "failed" ? failures + 1 : 0;
    const delay = pollDelay(failures);
    if (delay === null) { cleanup(); stopped(); }
    else schedule(delay);
  }
  function changed() { schedule(0); }
  function cleanup() {
    disposed = true;
    clearTimeout(timer);
    visibility.removeEventListener("visibilitychange", changed);
  }
  visibility.addEventListener("visibilitychange", changed);
  schedule(initialDelay);
  return cleanup;
}
