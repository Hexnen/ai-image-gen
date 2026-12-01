// C6 (2026-11-30) seam, stage 5 (2026-12-01): one bag of Hooks.on registrations per window (or tool), dropped together; a thin
// adapter over the moinen-sync S10 `scope` (scripts/shared/sync/scope.mjs). Unlike the library's scope this bag can be filled
// again after dispose (a window rendered / opened again): dispose() ends the inner library scope and starts a new one. A hook call
// that arrives after dispose (Foundry runs a copy of the hook list) is dropped by the library.
// Foundry only through globalThis, at call time (node tests swap Hooks).
import { createScopes } from "../shared/sync/scope.mjs";

const scopes = createScopes({
  io: {
    hooks: { on: (h, fn) => globalThis.Hooks.on(h, fn), off: (h, id) => globalThis.Hooks.off(h, id) },
    setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t),
    sceneId: () => globalThis.canvas?.scene?.id ?? null, trace: null
  }
});

/** const sc = scope(); sc.on(hook, fn) -> id; sc.dispose() turns every registration off (it can be filled again). */
export function scope(name = "moinens-ai-gen") {
  let inner = scopes.scope(name), size = 0;
  return {
    on(hook, fn) { size++; return inner.on(hook, fn); },
    dispose() { const was = inner; inner = scopes.scope(name); size = 0; was.dispose(); },
    get size() { return size; }
  };
}
