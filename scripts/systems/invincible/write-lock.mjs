// The per-hero write lock of the in-place writer, read side (cleanup AIG-2, 2026-12-02). Since then the writer's own lock
// (`flags.moinens-ai-gen.lock`) is a moinen-sync S7 lease {page, user, until, gen, born} (writer-exec.mjs withLock), and
// plus-ultra's chargen lock (`flags.invincible-plus-ultra.chargenLock`) is read in both the shapes it may have: the old
// {runId, userId, at} (plus-ultra apply.mjs A1 pattern) and the S7 lease shape (plus-ultra IPU-5 moves it to the library).
//
//   lockHolder(doc, path, {ttl, now, lease}) -> {user} of a LIVE lock record at `path` of the document, else null
//     S7 shape (a string `page`): live by the library's rule (server time, the holder user active, a sibling page alive, D110)
//     old shape (`runId`): live while now() - at < ttl, `now` = the clock that wrote `at` (ai-gen: Date.now; plus-ultra: its
//     own clock, game.time.serverTime when known); never mixed: bughunt R4-32 / MM-15
//   puClock() = plus-ultra apply.mjs `clock` (game.time.serverTime when > 0, else Date.now)
import { leaseFactory } from "../../sync/lib.mjs";

let factory = null;
/** the lease maker of this page (node: one stub page per module instance) */
export function lockLeases() { return (factory ??= leaseFactory()); }

export function puClock(fallback = () => Date.now()) {
  try { const t = Number(globalThis.game?.time?.serverTime); return Number.isFinite(t) && t > 0 ? t : fallback(); } catch { return fallback(); }
}

const getPath = (o, p) => String(p).split(".").reduce((x, k) => (x == null ? undefined : x[k]), o);

export function lockHolder(doc, path, { ttl, now = () => Date.now(), lease = null } = {}) {
  const src = doc?._source ?? doc;
  const rec = getPath(src, path);
  if (!rec || typeof rec !== "object") return null;
  if (typeof rec.page === "string") {
    let live = false;
    try { live = !!(lease ?? lockLeases())(doc, path, { ttl }).current().live; } catch { live = false; }
    return live ? { user: rec.user ?? null } : null;
  }
  if (rec.runId && now() - (Number(rec.at) || 0) < ttl) return { user: rec.userId ?? null };
  return null;
}
