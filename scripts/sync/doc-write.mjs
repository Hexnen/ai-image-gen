// C6 (2026-11-30), seam for moinen-sync S5 `docWrite`: the module's ONE local write queue and ONE key deletion.
// Same behaviour as the ~10 hand-made `chain = Promise.resolve()` queues and the two ForcedDeletion helpers it replaced.
// Stage 5 (2026-12-01, sync-primitives.md §14): kept as is. The queues serialise this page's read-change-write of WORLD SETTINGS
// (batch slots, recipes, depth index, call log files), not of one document, so the library's per-document `docWrite.queue` does
// not fit them; who may write is decided by the roles and leases of sync/lib.mjs. The per-page spend share (limits.mjs) is keyed by
// the library's page id.

import { timed, WRITE_MS } from "../shared/sync/doc-write.mjs";

/**
 * P20 (2026-12-01, sync-primitives.md §21 D113): a server write made inside a serial queue (a world setting, a document or
 * user update) never holds the queue for good. Foundry's socket dispatch has no timeout (F18): a write whose answer died with
 * the connection never settles, and every later write of that queue (the batch records, the cost) would wait forever. The
 * write rejects "writeTimeout" after writeTuning.ms (the library's WRITE_MS, 15 s); it may still land later. The queue itself
 * has no limit: it also runs long tasks (a pipeline step, an upscale) that are not writes.
 */
export const writeTuning = { ms: WRITE_MS };
export const timedWrite = (p) => timed(p, { ms: writeTuning.ms });

/**
 * A serial queue: `run(fn)` starts fn() after every earlier fn of the same queue has settled, and returns fn's own
 * promise (its value or its rejection). A rejected fn never blocks the later ones.
 */
export function serial() {
  let tail = Promise.resolve();
  return (fn) => {
    const run = tail.then(() => fn());
    tail = run.catch(() => {});
    return run;
  };
}

/**
 * Update pair that deletes the key at a dotted `path`: [path, ForcedDeletion] on Foundry 14, the legacy
 * ["<parent>.-=<key>", null] otherwise. Use as `upd[k] = v` with `const [k, v] = dropKey(path)`.
 */
export function dropKey(path) {
  const i = path.lastIndexOf(".");
  const parent = path.slice(0, i), key = path.slice(i + 1);
  const FD = globalThis.foundry?.data?.operators?.ForcedDeletion;
  return FD?.create ? [path, FD.create()] : [`${parent}.-=${key}`, null];
}

/**
 * AIG-7: a deletion VALUE for a dotted-path update (the `del` of the library's diffPaths): ForcedDeletion on Foundry 14.
 * Without it (node tests with a plain fake) null, which every reader treats as "not set".
 */
export function deletion() {
  const FD = globalThis.foundry?.data?.operators?.ForcedDeletion;
  return FD?.create ? FD.create() : null;
}
