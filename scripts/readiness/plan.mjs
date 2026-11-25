// UX phase 4 (I-3 + I-5 groundwork): the PLAN of a "Gotowość" selection. Pure (node tests: dev/test-readiness.mjs).
//
// ---------------------------------------------------------------------------------------------------------------------
// JobSpec: what one column will make for one actor. Columns return them from `plan(actor, recipe)`; the board orders
// them here; owners execute them with `run(specs)`. Part 2 (the dependency runner, I-5) takes the SAME objects:
//
//   {
//     id:        "<actorUuid>|<column>"            unique in a plan (one spec per cell; a column that needs two calls for
//                                                  one cell still returns ONE spec and splits it in its own run)
//     column:    "expressions"                     the registry column key
//     module:    "moinens-talking-heads"           owner (the entry's module)
//     actorUuid, actorName
//     label:     "5 min (poz. 2)"                  what is made, short, localized when planned (fallback text)
//     labelKey:  "MTH.Ready.Plan.expressions"?     bugfix L-4: the i18n key of `label` + its data, so a stored plan
//     labelData: {n: 5, q: {i18n: "AIIMG.Quality.medium", raw: "medium", lower: true}}?   shows the label in the
//                                                  language of the browser that renders it (jobLabel); a data value
//                                                  {i18n, raw?, lower?} is itself localized (raw when the key is unknown)
//     count:     5                                 paid pictures this spec makes (0 = free, e.g. a browser depth map)
//     mode:      "batch" | "fast"                  partia / teraz (a model without a Batch API runs "fast")
//     tier:      "type" | "draft" | "good" | "best"  the recipe's tier for this column ("type" = Własne)
//     deps:      ["anchor"]                        column keys of the SAME actor that must exist first
//     est:       {cost, low, source, n}            cost = the one price (upper, what the limits check); low = the
//                                                  typical price (range "≈ $low–$cost"); source "learned" | "table"
//     params:    {...}                             owner-only, JSON-safe (keys, levels, typeKey, description, ...): the
//                                                  runner never reads it, so a spec can be stored and run after a reload
//     needs:     "description"?                    the owner says what is missing before it can run (board asks for it)
//   }
//
// orderPlan(specs, statusOf) adds per spec: stage (1 = can start now), waitsFor (spec ids of the deps planned in the
// same plan), blocked ([{column, reason}] reason: "missing" = the dep is neither there nor planned, "running" = the dep
// is being made elsewhere, "description" = needs a description, "blocked" = a planned dep is itself blocked, "cycle"),
// runnable (stage 1 and nothing blocked). Part 2's runner: run every runnable spec; when a spec's owner reports it done
// (the column's status turns ready), every spec whose waitsFor are all done becomes runnable; one approved ceiling =
// plan.total.cost.
// ---------------------------------------------------------------------------------------------------------------------
import { GAP_STATES } from "./registry.mjs";

export const MODES = Object.freeze(["batch", "fast"]);
export const TIER_IDS = Object.freeze(["type", "draft", "good", "best"]);
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r6 = (v) => Math.round(v * 1e6) / 1e6;

export const cellKey = (actorUuid, column) => `${actorUuid}|${column}`;
export const splitCell = (k) => { const i = String(k).lastIndexOf("|"); return { actorUuid: String(k).slice(0, i), column: String(k).slice(i + 1) }; };

/** A spec as columns return it -> the normalized shape (ids, numbers, arrays). Returns null for junk. */
export function cleanSpec(raw, { column, module, actorUuid, actorName } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const col = String(raw.column ?? column ?? "");
  const uuid = String(raw.actorUuid ?? actorUuid ?? "");
  if (!col || !uuid) return null;
  const cost = Math.max(0, num(raw.est?.cost ?? raw.cost));
  const lowRaw = raw.est?.low ?? raw.low;
  const low = lowRaw === undefined || lowRaw === null ? cost : Math.min(cost, Math.max(0, num(lowRaw)));
  const spec = {
    id: String(raw.id ?? cellKey(uuid, col)),
    column: col, module: String(raw.module ?? module ?? ""), actorUuid: uuid, actorName: String(raw.actorName ?? actorName ?? ""),
    label: String(raw.label ?? ""), count: Math.max(0, Math.floor(num(raw.count ?? 1))),
    mode: MODES.includes(raw.mode) ? raw.mode : "batch",
    tier: TIER_IDS.includes(raw.tier) ? raw.tier : "type",
    deps: Array.isArray(raw.deps) ? [...new Set(raw.deps.map(String))] : [],
    est: { cost: r6(cost), low: r6(low), source: raw.est?.source === "learned" ? "learned" : "table", n: Math.max(0, Math.floor(num(raw.est?.n))) },
    params: raw.params && typeof raw.params === "object" ? raw.params : {}
  };
  if (raw.needs) spec.needs = String(raw.needs);
  Object.assign(spec, labelRef(raw));
  return spec;
}

/** bugfix L-4: {labelKey, labelData} of a spec / job when it has a usable key (JSON-safe data only), else {}. */
export function labelRef(raw) {
  const key = typeof raw?.labelKey === "string" ? raw.labelKey.trim() : "";
  if (!key) return {};
  const data = {};
  for (const [k, v] of Object.entries(raw.labelData && typeof raw.labelData === "object" ? raw.labelData : {})) {
    if (typeof v === "number" || typeof v === "string") data[k] = v;
    else if (v && typeof v === "object" && (typeof v.i18n === "string" || v.raw !== undefined)) {
      data[k] = { ...(typeof v.i18n === "string" ? { i18n: v.i18n } : {}), ...(v.raw !== undefined ? { raw: String(v.raw) } : {}), ...(v.lower ? { lower: true } : {}) };
    }
  }
  return { labelKey: key, labelData: data };
}

/**
 * bugfix L-4: a job's label in the language of THIS browser (a plan is stored with the label made when it was planned).
 * `i18n` = {has, localize, format} (game.i18n). Falls back to the stored `label` when there is no key or it is unknown.
 */
export function jobLabel(job, i18n) {
  const key = job?.labelKey;
  if (!key || !i18n?.has?.(key)) return String(job?.label ?? "");
  const data = {};
  for (const [k, v] of Object.entries(job.labelData ?? {})) {
    if (v && typeof v === "object") {
      const t = v.i18n && i18n.has(v.i18n) ? i18n.localize(v.i18n) : String(v.raw ?? "");
      data[k] = v.lower ? t.toLocaleLowerCase() : t;
    } else data[k] = v;
  }
  return i18n.format(key, data);
}

/** bugfix L-5: the confirm / started texts of a plan: "stage by stage" only when it really has more than one stage. */
export const planTextKeys = (stages) => (Number(stages) > 1
  ? { confirm: "AIIMG.Plan.Confirm.Text", started: "AIIMG.Plan.Started" }
  : { confirm: "AIIMG.Plan.Confirm.TextOne", started: "AIIMG.Plan.StartedOne" });

/**
 * Order specs into stages by their deps.
 * @param {object[]} specs  cleanSpec() results (one per cell)
 * @param {(actorUuid:string, column:string) => string|undefined} statusOf  the cell's current state (registry STATES)
 * @returns {{jobs:object[], stages:{stage:number, columns:string[], ids:string[]}[], total:{cost,low,count},
 *   runnable:{cost,low,count,ids:string[]}, blocked:string[], waiting:string[]}}
 */
export function orderPlan(specs = [], statusOf = () => undefined) {
  const byCell = new Map();
  for (const s of specs) if (s) byCell.set(cellKey(s.actorUuid, s.column), s);
  const memo = new Map();   // id -> {stage, blocked, waitsFor}
  const visit = (s, path) => {
    if (memo.has(s.id)) return memo.get(s.id);
    if (path.has(s.id)) return { stage: 1, blocked: [{ column: s.column, reason: "cycle" }], waitsFor: [] };
    path.add(s.id);
    const waitsFor = [], blocked = [];
    let stage = 1;
    if (s.needs) blocked.push({ column: s.column, reason: s.needs });
    for (const d of s.deps) {
      const dep = byCell.get(cellKey(s.actorUuid, d));
      if (dep) {
        const r = visit(dep, path);
        waitsFor.push(dep.id);
        stage = Math.max(stage, r.stage + 1);
        if (r.blocked.length) blocked.push({ column: d, reason: "blocked" });
        continue;
      }
      const st = statusOf(s.actorUuid, d);
      if (st === "ready" || st === "stale") continue;   // made (maybe from an older base): usable as a source
      blocked.push({ column: d, reason: st === "running" ? "running" : "missing" });
    }
    path.delete(s.id);
    const out = { stage, blocked, waitsFor };
    memo.set(s.id, out);
    return out;
  };
  const jobs = [];
  for (const s of byCell.values()) {
    const r = visit(s, new Set());
    jobs.push({ ...s, stage: r.stage, waitsFor: r.waitsFor, blocked: r.blocked, runnable: r.stage === 1 && !r.blocked.length });
  }
  jobs.sort((a, b) => a.stage - b.stage || a.actorName.localeCompare(b.actorName) || a.column.localeCompare(b.column));
  const stageMap = new Map();
  for (const j of jobs) {
    const st = stageMap.get(j.stage) ?? { stage: j.stage, columns: [], ids: [] };
    if (!st.columns.includes(j.column)) st.columns.push(j.column);
    st.ids.push(j.id);
    stageMap.set(j.stage, st);
  }
  const sum = (list) => ({ cost: r6(list.reduce((a, j) => a + j.est.cost, 0)), low: r6(list.reduce((a, j) => a + j.est.low, 0)), count: list.reduce((a, j) => a + j.count, 0) });
  const run = jobs.filter((j) => j.runnable);
  return {
    jobs,
    stages: [...stageMap.values()].sort((a, b) => a.stage - b.stage),
    total: sum(jobs),
    runnable: { ...sum(run), ids: run.map((j) => j.id) },
    blocked: jobs.filter((j) => j.blocked.length).map((j) => j.id),
    waiting: jobs.filter((j) => !j.runnable && !j.blocked.length).map((j) => j.id)
  };
}

/** Column order of the stages for the one-line summary ("portrety -> wzorce -> miny + paski"). */
export const stageColumns = (plan) => plan.stages.map((s) => s.columns);

// ------------------------------------------------------------------------------------------------ selection

/**
 * Cells "Zaznacz braki" selects: a gap state, a column that can plan (not manual), and the recipe wants the column.
 * @param {{actorUuid:string}[]} rows
 * @param {{key:string, manual?:boolean, plan?:any}[]} columns
 * @param {(actorUuid, column) => string|undefined} statusOf
 * @param {(row, column) => boolean} [wants]  the row's recipe has this asset on
 */
export function gapCells(rows, columns, statusOf, wants = () => true) {
  const out = [];
  for (const r of rows) for (const c of columns) {
    if (c.manual || !c.plan) continue;
    if (!GAP_STATES.includes(statusOf(r.actorUuid, c.key))) continue;
    if (!wants(r, c)) continue;
    out.push(cellKey(r.actorUuid, c.key));
  }
  return out;
}

/** A cell the board may select: a planned (not manual) column whose state is a gap (missing / stale / error). Ready,
 *  running and n-a cells are never selected: the board fills gaps, a deliberate remake stays in the owner's editor. */
export const selectable = (column, state) => !!column && !column.manual && !!column.plan && GAP_STATES.includes(state);

/** Every cell of the rectangle between two cells (shift+click), in row/column order; [] when either is unknown. */
export function rangeCells(rowIds, colKeys, fromKey, toKey) {
  const a = splitCell(fromKey), b = splitCell(toKey);
  const r1 = rowIds.indexOf(a.actorUuid), r2 = rowIds.indexOf(b.actorUuid);
  const c1 = colKeys.indexOf(a.column), c2 = colKeys.indexOf(b.column);
  if (r1 < 0 || r2 < 0 || c1 < 0 || c2 < 0) return [];
  const out = [];
  for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) out.push(cellKey(rowIds[r], colKeys[c]));
  return out;
}

/** Toggle a group of cells: all already selected -> remove them all, else add them all. Returns a new Set. */
export function toggleCells(selected, keys) {
  const next = new Set(selected);
  if (!keys.length) return next;
  const all = keys.every((k) => next.has(k));
  for (const k of keys) all ? next.delete(k) : next.add(k);
  return next;
}

/** "≈ $1.90–$2.40" parts: {low, high, same} (same = one figure is enough). */
export function priceRange(total = {}) {
  const high = num(total.cost), low = Math.min(high, num(total.low ?? high));
  return { low, high, same: high <= 0 || high - low < Math.max(0.005, high * 0.03) };
}
