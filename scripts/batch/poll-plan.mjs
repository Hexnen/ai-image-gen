// UX phase 3 (I-14): ONE adaptive batch poller for ai-gen and every module that submits through it (Talking Heads had
// its own 30 s timer next to ai-gen's 5 min one). Pure: no Foundry imports, testable in Node.
//  - a batch sent less than FAST_WINDOW_MS ago is asked about every FAST_MS (small jobs often finish in a few minutes)
//  - otherwise every SLOW_MS (both providers promise "within 24 h"; a status check is a free GET)

export const FAST_MS = 30_000;
export const SLOW_MS = 5 * 60_000;
export const FAST_WINDOW_MS = 20 * 60_000;
const ACTIVE = new Set(["pending", "cancelling", "submitting"]);

/** Delay until the next check: fast while a young batch is out (or a cancel is being confirmed), else slow. */
export function nextPollDelay(records, now = Date.now(), { kickedAt = 0 } = {}) {
  let young = now - (Number(kickedAt) || 0) < FAST_WINDOW_MS;
  for (const r of records ?? []) {
    if (!r || !ACTIVE.has(r.status)) continue;
    if (r.status === "cancelling") { young = true; break; }
    const t = Number(r.createdAt);
    if (Number.isFinite(t) && now - t < FAST_WINDOW_MS) { young = true; break; }
  }
  const anyActive = (records ?? []).some((r) => r && ACTIVE.has(r.status));
  return anyActive && young ? FAST_MS : SLOW_MS;
}
