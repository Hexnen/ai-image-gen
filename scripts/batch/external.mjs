// Batch results for OTHER modules (api.submitImageBatch): a module registers a handler under an id at every start, and a
// batch item whose meta carries `apply: <id>` is saved (provider bytes untouched, the caller's exact name) and handed to
// that handler instead of being applied to a document. Pure registry: no Foundry imports, testable in Node.

const handlers = new Map();
export const APPLY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

/**
 * Register (or replace) the handler for batch items with `meta.apply === id`.
 * The handler gets `{ path, item: {id, meta}, batch: {id, provider, model}, payload, cost }` and may be async; a throw
 * keeps the saved file and the item is retried at the next check (`permanent: true` on the error = do not retry).
 * @returns {() => void} unregister
 */
export function registerBatchApply(id, fn) {
  if (!APPLY_ID_RE.test(String(id ?? ""))) throw new Error(`registerBatchApply: bad id "${id}".`);
  if (typeof fn !== "function") throw new Error("registerBatchApply: the handler must be a function.");
  handlers.set(id, fn);
  return () => { if (handlers.get(id) === fn) handlers.delete(id); };
}

export const batchApplyHandler = (id) => handlers.get(id) ?? null;
