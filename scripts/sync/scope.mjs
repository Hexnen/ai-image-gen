// C6 (2026-11-30), seam for moinen-sync S10 `scope`: one bag of Hooks.on registrations per window (or tool), dropped
// together. Replaces the hand-made `#hooks` arrays / single `#hook` handles of the windows; the moinen-sync `scope`
// primitive (timers, listeners, workers, AbortSignal) replaces this file at the migration stage.

/** const sc = scope(); sc.on(hook, fn) -> id; sc.dispose() turns every registration off (it can be filled again). */
export function scope() {
  let ids = [];
  return {
    on(hook, fn) {
      const id = Hooks.on(hook, fn);
      ids.push([hook, id]);
      return id;
    },
    dispose() {
      const all = ids;
      ids = [];
      for (const [hook, id] of all) Hooks.off(hook, id);
    },
    get size() { return ids.length; }
  };
}
