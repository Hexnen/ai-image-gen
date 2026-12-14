// Batch results for OTHER modules (api.submitImageBatch): a module registers a handler under an id at every start, and a
// batch item whose meta carries `apply: <id>` is saved (provider bytes untouched, the caller's exact name) and handed to
// that handler instead of being applied to a document. Pure registry: no Foundry imports, testable in Node.

const handlers = new Map();
export const APPLY_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

/**
 * Register (or replace) the handler for batch items with `meta.apply === id`.
 * The handler gets `{ path, item: {id, meta}, batch: {id, provider, model}, payload, cost, secret, picked? }` and may be
 * async; a throw keeps the saved file and the item is retried at the next check (`permanent: true` on the error = do not
 * retry). Returning `{park: "changed"}` = its target changed since sending, nothing applied: the result waits for the GM's
 * pick in the batches window, and the pick calls the handler again with `picked: true` (apply it: the GM chose it).
 * @returns {() => void} unregister
 */
export function registerBatchApply(id, fn, ui = null) {
  if (!APPLY_ID_RE.test(String(id ?? ""))) throw new Error(`registerBatchApply: bad id "${id}".`);
  if (typeof fn !== "function") throw new Error("registerBatchApply: the handler must be a function.");
  handlers.set(id, fn);
  if (ui) registerBatchUi(id, ui);
  return () => { if (handlers.get(id) === fn) { handlers.delete(id); uis.delete(id); } };
}

export const batchApplyHandler = (id) => handlers.get(id) ?? null;

/**
 * Optional UI hooks of a module's batch items (TH #6), used by the batches window and the batch notifications:
 *  - describe(item) -> {name?, kind?}            what the item is for people ("Miny", "Mina: uśmiech")
 *  - open({batch, item}) -> void                 open the place that can act on it (e.g. the module's workshop)
 *  - openLabel: string                           button text / tooltip for `open` (already localized)
 *  - context(item) -> (Promise of) {subject?, pictures?:[{label, path}], candidate?, use?, parked?, note?}  what the
 *    pick window shows beside a waiting version: what it belongs to, the picture it was made from and the one shown now,
 *    what "Use this" will do (all texts localized)
 * Without them the window shows the actor/document name from `payload.actorUuid` or `target.uuid` and opens its sheet.
 */
const uis = new Map();
export function registerBatchUi(id, { describe, open, openLabel, context } = {}) {
  if (!APPLY_ID_RE.test(String(id ?? ""))) throw new Error(`registerBatchUi: bad id "${id}".`);
  uis.set(id, {
    describe: typeof describe === "function" ? describe : null,
    open: typeof open === "function" ? open : null,
    openLabel: typeof openLabel === "string" ? openLabel : "",
    context: typeof context === "function" ? context : null
  });
  return () => uis.delete(id);
}
export const batchUi = (id) => uis.get(id) ?? null;
