// 2026-12-06 (owner): free local runs in the call log, the pure part (no Foundry: Node tests, depth/run.mjs, log-logic.mjs).
// The writer is call-log.mjs logFreeRun (same file, redaction and secrets rules as paid rows). A free row has
// `costKind: "free"` and `cost: 0`: never spend (log-logic spentOf), never a cost sample (cost-learning isSample), never
// booked against the limits.

/** Provider of a run made by a model in the GM's browser (WebGPU / WASM): no key, no price. */
export const LOCAL_PROVIDER = "browser";
/** `costKind` of a free run. */
export const FREE_COST = "free";
/** Kinds of free local runs (the log window's "Mode" column and filter). */
export const FREE_KINDS = ["depth", "cutout", "upscale"];

/** Is this row a free local run (never spend, never a cost sample)? */
export const isFreeEntry = (e) => !!e && e.costKind === FREE_COST;

/** The status of a free run that threw: a cancel is "cancelled", anything else "error" (as for paid calls). */
export const freeStatusOf = (err) => (err?.name === "AbortError" || err?.cancelled ? "cancelled" : "error");

/**
 * The log row of one free local run (pure). Same fields as a paid row where they apply: provider = the engine,
 * model, kind, route (device / method), target and subject, duration; cost 0, costKind "free".
 * @param {{kind:string, model?:string, engine?:string, status?:string, error?:any, durationMs?:number}} o  + any LOG_FIELDS
 */
export function freeRunEntry({ kind, model, engine = LOCAL_PROVIDER, status = "ok", error, ...rest } = {}) {
  const e = { ...rest, kind, provider: engine, model, status, cost: 0, costKind: FREE_COST };
  if (error !== undefined && error !== null && error !== "") e.error = String(error?.message ?? error);
  else delete e.error;
  return e;
}
