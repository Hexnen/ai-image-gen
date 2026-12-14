// UX phase 4 (I-3): the READINESS REGISTRY behind the "Gotowość" board. Pure: no Foundry imports (node tests load it).
//
// Every module that makes pictures for a character registers its asset COLUMNS here (`api.readiness.register(entry)`):
// ai-gen supplies portrait, token, depth and parallax; Talking Heads supplies anchor, expressions, strip, eye frame,
// pose and intro text. The board asks each column, per actor, "how ready is this?" and, for the cells the GM selects,
// "what would you make, for how much?". It never edits an asset itself: it opens the owner's editor or hands the job
// specs back to the owner's `run`.
//
// Column entry (all functions may be async; a throwing function makes that cell "error" with the message, never the
// whole board):
//   key       "portrait" | "anchor" | ...   [a-z][a-z0-9-]{0,39}, unique (a second register with the same key replaces it)
//   label     string (already localized) or () => string
//   module    owning module id ("moinens-ai-gen", "moinens-talking-heads")
//   order     number: column position (ai-gen 10..40, Talking Heads 100..160)
//   short?    a shorter label for the narrow column head (default = label)
//   icon?     Font Awesome class for the head
//   applies?  (actor) => boolean   (default: every actor); false = the cell is "n-a"
//   status    (actor, ctx) => {state, detail?, title?, at?}   state: ready | missing | running | stale | error | n-a
//             ctx.recipe = the row's recipe (part 2: a column counts only what the recipe asks for, e.g. its expressions)
//             detail: a short text shown in the cell instead of the state word ("6/8", "jak portret")
//             title: the cell's tooltip (why); at: when the asset was made (ms), for the owner's own stale checks
//             code?: (error only) "save" | "refused" | "unprocessed": the free way out a plan offers instead of paying again
//   deps?     [column keys] the asset is made FROM (same actor): portrait -> anchor -> expressions ...
//   manual?   true: made by hand (eye frame, intro text). Never planned or run; the cell only opens the editor.
//   open      (actor, {focus}) => void   opens the owning editor at that slot (generate dialog, TH workshop, ...)
//   plan?     (actor, recipe, ctx) => JobSpec[]   what this column would make for the actor under the recipe; [] = nothing
//             to do (already as the recipe wants). See plan.mjs for the JobSpec shape (the dependency runner's input).
//   previews? (actor) => [paths]   the pictures of this cell, for the character's tree (thumbnails)
//   estimate? (jobSpecs) => {cost, low?, source?}   price of the given specs again (e.g. after the mode changed); default:
//             the sum of the specs' own `est`
//   run?      (jobSpecs, ctx) => {ok:string[], failed:{id, error, code?}[], picks?:string[]}   submits the specs through
//             the owner's existing flow. Part 2: the plan engine (plan-engine.mjs) calls it per column with every actor
//             whose turn it is (ctx.cast = true: put them in ONE partia per model where the flow allows), only for specs
//             whose deps are done. code "limit" = an ai-gen limit refused it (the plan waits for the GM, no failure);
//             picks = ids whose versions the GM picks first (their children wait for the pick)
//   recipe?   {tiers?: boolean, options?: RecipeOption[]}   what the recipe editor offers for this column:
//             tiers: the Własne / Szkic / Dobra / Najlepsza choice; options: module-specific choices stored in
//             recipe.options[module][option.key] ({key, label, type: "select"|"levels", choices?, items?, default})
//
// Changes (register, unregister, readinessChanged) fire the local hook "moinensAiGen.readinessUpdate".

/** The six cell states (plus nothing else). */
export const STATES = Object.freeze(["ready", "missing", "running", "stale", "error", "n-a"]);
/** Cell state -> gen kit pill state (styles/ui-kit.css): icon + word + tone, never colour alone. */
export const KIT_OF = Object.freeze({ ready: "ok", missing: "missing", running: "running", stale: "warn", error: "error", "n-a": "none" });
/** States the "Zaznacz braki" button selects (a gap the recipe can fill). */
export const GAP_STATES = Object.freeze(["missing", "stale", "error"]);
export const KEY_RE = /^[a-z][a-z0-9-]{0,39}$/;
/** Recipe option keys are stored in recipe.options[module] and may be camelCase ("keyColor"). */
export const OPT_RE = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
export const READINESS_VERSION = 1;

const str = (v, n = 200) => (typeof v === "string" ? v.slice(0, n) : "");
const fn = (v) => (typeof v === "function" ? v : null);

/** Any status answer -> {state, detail, title, at}. Unknown / missing state = "error" (the column broke its contract). */
export function cleanStatus(raw) {
  if (typeof raw === "string") raw = { state: raw };
  if (!raw || typeof raw !== "object") return { state: "error", detail: "", title: "no status", at: 0 };
  const state = STATES.includes(raw.state) ? raw.state : "error";
  const out = { state, detail: str(raw.detail, 40), title: str(raw.title, 300), at: Number.isFinite(raw.at) ? raw.at : 0 };
  // p4fix R-04: an error's kind, so a plan offers the free way out: "save" (paid picture not saved: save it again),
  // "refused" (change the description first), "unprocessed" (process again in the owner's editor)
  const code = str(raw.code, 20);
  if (state === "error" && /^[a-z][a-zA-Z]{0,19}$/.test(code)) out.code = code;
  if (!STATES.includes(raw.state)) out.title = out.title || `bad state: ${String(raw.state).slice(0, 30)}`;
  return out;
}

/** A column entry checked and frozen. Throws on a missing key / status / open. */
export function cleanEntry(e = {}) {
  if (!e || typeof e !== "object") throw new Error("readiness: entry must be an object");
  const key = String(e.key ?? "");
  if (!KEY_RE.test(key)) throw new Error(`readiness: bad column key "${key}"`);
  if (!fn(e.status)) throw new Error(`readiness: column "${key}" needs status(actor)`);
  if (!fn(e.open)) throw new Error(`readiness: column "${key}" needs open(actor)`);
  const deps = Array.isArray(e.deps) ? [...new Set(e.deps.map(String).filter((d) => KEY_RE.test(d) && d !== key))] : [];
  const recipe = e.recipe && typeof e.recipe === "object" ? {
    tiers: !!e.recipe.tiers,
    options: Array.isArray(e.recipe.options) ? e.recipe.options.filter((o) => o && OPT_RE.test(String(o.key ?? "")) && ["select", "levels"].includes(o.type)) : []
  } : { tiers: false, options: [] };
  return Object.freeze({
    key, module: str(e.module, 80) || "unknown", order: Number.isFinite(e.order) ? e.order : 500,
    label: typeof e.label === "function" ? e.label : str(e.label, 80) || key,
    short: typeof e.short === "function" ? e.short : str(e.short, 40) || null,
    icon: str(e.icon, 80), manual: !!e.manual, deps: Object.freeze(deps),
    applies: fn(e.applies), status: e.status, open: e.open, previews: fn(e.previews),
    plan: e.manual ? null : fn(e.plan), estimate: fn(e.estimate), run: e.manual ? null : fn(e.run),
    recipe: Object.freeze(recipe)
  });
}

/** The label text of an entry (labels may be functions so they follow the client language). */
export const labelOf = (e, short = false) => {
  const l = short && e?.short ? e.short : e?.label;
  try { return typeof l === "function" ? String(l()) : String(l ?? e?.key ?? ""); } catch { return String(e?.key ?? ""); }
};

/**
 * A registry instance. `emit` is called after every change (Foundry: the local hook). Columns are listed by `order`,
 * then by registration.
 */
export function createRegistry({ emit = () => {} } = {}) {
  const cols = new Map();
  let seq = 0;
  const changed = () => { try { emit(); } catch (e) { console.warn("moinens-ai-gen | readinessUpdate", e); } };
  return {
    /** @returns {() => void} unregister (only removes this very registration) */
    register(entry) {
      const e = cleanEntry(entry);
      const rec = { e, n: ++seq };
      cols.set(e.key, rec);
      changed();
      return () => { if (cols.get(e.key) === rec) { cols.delete(e.key); changed(); } };
    },
    unregister(key) { if (cols.delete(String(key))) changed(); },
    get: (key) => cols.get(String(key))?.e ?? null,
    list: () => [...cols.values()].sort((a, b) => a.e.order - b.e.order || a.n - b.n).map((r) => r.e),
    changed
  };
}

/**
 * The status of one cell, never throwing: n-a when the column does not apply, the column's own answer otherwise, and
 * "error" with the message when the column throws.
 */
export async function cellStatus(entry, actor, ctx = {}) {
  try {
    if (entry.applies && !(await entry.applies(actor))) return { state: "n-a", detail: "", title: "", at: 0 };
    return cleanStatus(await entry.status(actor, ctx));
  } catch (e) {
    return { state: "error", detail: "", title: String(e?.message ?? e).slice(0, 300), at: 0 };
  }
}

/**
 * Stale rule shared by the columns: an asset made at `madeAt` from a base that changed at `baseAt` (both ms) is stale
 * when the base is newer. Unknown times (0 / missing) never make anything stale (no false alarms).
 */
export function isStale(madeAt, baseAt) {
  const m = Number(madeAt), b = Number(baseAt);
  return Number.isFinite(m) && Number.isFinite(b) && m > 0 && b > 0 && b > m;
}
