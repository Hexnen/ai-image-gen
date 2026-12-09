// Cleanup AIG-4 (2026-12-02), moinen-sync S6 `worldStore` (Data/dev-shared/sync-primitives.md §4 S6; pattern P2): the world
// settings that pages read-modify-write are written as OPERATIONS by ONE writer, the active GM's acting page, in one queue per
// setting, each applied to a FRESH read just before the write. Any other page (another GM, a second tab of the active GM) asks it
// through the library's rpc (S3). A world setting is one value: every game.settings.set replaces it whole, so before this two GM
// pages that built the value from their own copies at the same time lost one change (last write wins; bughunt r3-r5 healed it
// for recipes / depth index with a re-read + re-apply, never for the type configs or the tier overrides).
//
//   imageTypes   (config-store.mjs)  set {k, value} / del {k} / patch {k, patch}: one type's saved configuration
//   tiers        (hub-app.mjs)       edits {shown, now} (the tier fields changed in the hub, over the stored overrides) / clear
//   recipes      (readiness/index)   save {recipe} / remove {id} / setDefault {type, id} / saveCustom {recipe}
//   depthIndex   (depth/depth-index) apply {batch}: this page's queued remember / forget / backfill entries
//   tokenFrameTypes (parallax/token-frame) set {k, value}: one actor type's Tokenizer-frame choice (null = default)
// The ops are pure, synchronous and idempotent (set / delete / merge of named keys), so a request taken over by a new writer
// (D17) may run twice without harm. Not here: `tileOptions` (the AI Tile window saves its whole option set: no read-modify-write,
// the last save wins by design) and the one-time migrations at ready.
//
// Where the op runs (worldOp):
//   - Foundry with the library built: the store's op (the writer page runs it locally, others ask it). The writer's answer comes
//     after the setting's own broadcast reached this page (same socket, sent first), so a caller reading the setting after the
//     await sees the new value, as before.
//   - "noWriter" (no active GM elected yet) on a GM page: the caller's old local path, as before (pvfx PVFX-7 rule).
//   - node tests (no Foundry) and before mountWorldStores: the old local path. Callers keep their old code for it (`local`).
// ALL PAGES OF A TABLE MUST RUN THE SAME VERSION (the rpc names `moinens-ai-gen.ws:<setting>` are new; an old page neither asks
// nor answers them). Reload every client after an update.
import { MODULE_ID } from "../constants.mjs";
import { inFoundry, syncLib } from "./lib.mjs";
import { normalizeTierOverrides } from "../tiers.mjs";
import { tierEditsOnto } from "../hub-model.mjs";
import { normalizeStore, upsertRecipe, removeRecipe, setDefault, mergeCustom } from "../readiness/recipes.mjs";
import { mergeIndexBatch } from "../depth/depth-index.mjs";

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const stable = (v) => JSON.stringify(v, (k, x) => (isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

/** setting name -> op name -> (current value, args) => next value (same object / undefined = nothing written) */
export const OPS = Object.freeze({
  imageTypes: Object.freeze({
    set: (v, { k, value }) => ({ ...(isObj(v) ? v : {}), [k]: value }),
    del: (v, { k }) => {
      if (!isObj(v) || !Object.hasOwn(v, k)) return v;
      const next = { ...v };
      delete next[k];
      return next;
    },
    /** W7-B patchSavedConfig: only a type that has a saved configuration (others take their registered defaults) */
    patch: (v, { k, patch }) => {
      const saved = isObj(v) ? v[k] : null;
      if (!saved || typeof saved !== "object" || !isObj(patch)) return v;
      return { ...v, [k]: { ...saved, ...patch } };
    }
  }),
  tiers: Object.freeze({
    edits: (v, { shown, now }) => {
      const before = normalizeTierOverrides(v);
      const next = normalizeTierOverrides(tierEditsOnto(before, shown ?? {}, now ?? {}));
      return stable(next) === stable(before) ? v : next;
    },
    /** the hub without its rendered form (it could not be read): the whole tier table as submitted */
    replace: (v, { value }) => normalizeTierOverrides(value),
    clear: () => ({})
  }),
  recipes: Object.freeze({
    save: (v, { recipe }) => upsertRecipe(normalizeStore(v), recipe),
    remove: (v, { id }) => removeRecipe(normalizeStore(v), id),
    setDefault: (v, { type, id }) => setDefault(normalizeStore(v), type, id),
    saveCustom: (v, { recipe }) => mergeCustom(normalizeStore(v), recipe)
  }),
  depthIndex: Object.freeze({
    apply: (v, { batch }) => mergeIndexBatch(v, batch)
  }),
  /** 2026-12-09 (parallax/token-frame.mjs setTypeFrame): one actor type's Tokenizer-frame choice; null = back to the default */
  tokenFrameTypes: Object.freeze({
    set: (v, { k, value }) => {
      const cur = isObj(v) ? v : {};
      if (typeof value !== "boolean") {
        if (!Object.hasOwn(cur, k)) return v;
        const next = { ...cur };
        delete next[k];
        return next;
      }
      return cur[k] === value ? v : { ...cur, [k]: value };
    }
  })
});

const stores = new Map();   // setting -> the library's worldStore

/** Mount the stores (init, on EVERY client: the rpc handler must exist on the page that writes). Foundry only; idempotent. */
export function mountWorldStores() {
  if (!inFoundry()) return false;
  const S = syncLib();
  for (const [key, ops] of Object.entries(OPS)) {
    if (stores.has(key)) continue;
    const lib = Object.fromEntries(Object.entries(ops).map(([n, fn]) => [n, (cur, args) => fn(cur, args ?? {})]));
    stores.set(key, S.worldStore(`${MODULE_ID}.${key}`, { role: "activeGM", ops: lib, idempotent: true }));
  }
  return true;
}

/** node tests only */
export const _resetStores = () => stores.clear();
export const mounted = (key) => stores.has(key);

/**
 * Apply one op to a world setting: worldOp("imageTypes", "set", {k, value}, {local}). Resolves with the stored value after it.
 * `local()` = the caller's old path (fresh read, change, set, here), used without the library and on a GM page with no writer.
 */
export async function worldOp(key, name, args, { local } = {}) {
  if (!Object.hasOwn(OPS, key) || !Object.hasOwn(OPS[key], name)) throw new Error(`${MODULE_ID} | unknown world op ${key}.${name}`);
  const store = inFoundry() ? stores.get(key) : null;
  if (!store) return local ? local() : runHere(key, name, args);
  try { return await store.op(name, args); }
  catch (e) {
    // no active GM elected (yet): a GM page still writes, as before (a player never writes world settings)
    if (String(e?.message ?? e) === "noWriter" && globalThis.game?.user?.isGM) return local ? local() : runHere(key, name, args);
    throw e;
  }
}

/** The plain local path: fresh read, op, set when changed (one queue per setting on this page). */
const chains = new Map();
function runHere(key, name, args) {
  const job = async () => {
    const g = globalThis.game;
    const cur = g.settings.get(MODULE_ID, key);
    const copy = cur === undefined ? undefined : JSON.parse(JSON.stringify(cur));
    const next = OPS[key][name](copy, args ?? {});
    if (next === undefined || JSON.stringify(next) === JSON.stringify(cur)) return cur;
    await g.settings.set(MODULE_ID, key, next);
    return next;
  };
  const p = (chains.get(key) ?? Promise.resolve()).then(job, job);
  chains.set(key, p.catch(() => {}));
  return p;
}
