// C6 (2026-11-30), seam for moinen-sync S5 `docWrite`: the module's ONE local write queue and ONE key deletion.
// Same behaviour as the ~10 hand-made `chain = Promise.resolve()` queues and the two ForcedDeletion helpers it replaced.
// Stage 5 (2026-12-01, sync-primitives.md §14): kept as is. The queues serialise this page's read-change-write of WORLD SETTINGS
// (batch slots, recipes, depth index, call log files), not of one document, so the library's per-document `docWrite.queue` does
// not fit them; who may write is decided by the roles and leases of sync/lib.mjs. The per-page spend share (limits.mjs) is keyed by
// the library's page id.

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
