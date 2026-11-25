// UX phase 3 (I-1): in-memory registry of generation work that has no record of its own.
//  - Now runs in flight in THIS browser (executeGeneration registers each one; nothing is written to the world: batch
//    records are a world setting players can read, so the queue never stores more there)
//  - job sources registered by other modules (api.jobs.register): Talking Heads lists its own in-browser work
//    (generating, cutting out, depth, unprocessed, failed) with a label and an "open" action of its own
// Changes are announced with the local hook "moinensAiGen.jobsUpdate" (Pracownia re-renders, the badge repaints).

const now = new Map();      // id -> job
const sources = new Map();  // id -> {id, title, list, act, ownsNow, attention}
let seq = 0;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;

function emit() {
  try { globalThis.Hooks?.callAll?.("moinensAiGen.jobsUpdate"); } catch (e) { console.warn("moinens-ai-gen | jobsUpdate", e); }
}

/**
 * A Now run started. @returns {() => void} end (idempotent)
 * @param {{uuid?, name?, img?, typeKey?, caller?, count?, estimate?}} info
 */
export function startNowJob(info = {}) {
  const id = `n${++seq}`;
  now.set(id, {
    id, uuid: String(info.uuid ?? ""), name: String(info.name ?? ""), img: String(info.img ?? ""),
    typeKey: String(info.typeKey ?? ""), caller: String(info.caller ?? ""), count: Number(info.count) || 1,
    estimate: Number(info.estimate) || 0, startedAt: Date.now()
  });
  emit();
  let done = false;
  return () => { if (done) return; done = true; now.delete(id); emit(); };
}

export const listNowJobs = () => [...now.values()];

/**
 * Register a job source (another module's own work).
 * @param {{id:string, title?:string, list:() => object[], act?:(rowId:string) => any, ownsNow?:boolean}} src
 *   list   rows: [{id, uuid?, name?, img?, what, state, detail?, cost?, at?, actionLabel?, attention?}]
 *          state: "running" | "processing" | "error" | "refused" | "retry" | "pick" | "done" (see jobs-model.mjs STATES)
 *   act    the row's action (shown as a button with `actionLabel`), e.g. open the module's workshop
 *   ownsNow  true: ai-gen's own Now rows of this caller are hidden (the source describes them better)
 * @returns {() => void} unregister
 */
export function registerJobSource(src = {}) {
  const id = String(src.id ?? "");
  if (!ID_RE.test(id)) throw new Error(`jobs.register: bad id "${id}".`);
  if (typeof src.list !== "function") throw new Error("jobs.register: `list` must be a function.");
  const entry = {
    id, title: String(src.title ?? ""), list: src.list,
    act: typeof src.act === "function" ? src.act : null, ownsNow: !!src.ownsNow
  };
  sources.set(id, entry);
  emit();
  return () => { if (sources.get(id) === entry) { sources.delete(id); emit(); } };
}

export const jobSources = () => [...sources.values()];
export const jobSource = (id) => sources.get(id) ?? null;
/** Callers whose Now work their own source describes. */
export const ownedCallers = () => new Set([...sources.values()].filter((s) => s.ownsNow).map((s) => s.id));

/** A source changed its rows (modules call api.jobs.changed() so an open Pracownia refreshes). */
export const jobsChanged = () => emit();
