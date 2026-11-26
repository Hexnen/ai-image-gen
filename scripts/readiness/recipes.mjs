// UX phase 4 (I-4): RECIPES ("Przepisy"). Pure (node tests: dev/test-readiness.mjs). Stored in the world setting
// `recipes` (no secrets; GM writes, everyone may read like every world setting).
//
// A recipe says WHICH images to make for a kind of character and at WHICH quality tier; never HOW (prompt templates,
// sizes and models stay in the image-type config: "type config = how, recipe = which + tier").
//
//   Recipe { id, name, starter?, mode: "batch"|"fast",
//            assets: { [column]: { on: boolean, tier: "type"|"draft"|"good"|"best" } },   "type" = Własne (the type's
//                                                                                          own settings / TH's own)
//            options: { [moduleId]: { ... } } }   module choices (TH: keyColor, depthChoice, levels {expr: 0..3},
//                                                 models = the explicit model/quality of "Własny")
//   Store  { v, list: Recipe[], defaults: { [actorType]: recipeId } }
//
// "custom" (Własny) is the recipe Talking Heads keeps in step with its own workshop settings (genPrefs): nothing the GM
// set there is lost. The starters below are seeded once and are then ordinary, editable recipes.

export const RECIPE_SETTING = "recipes";
export const RECIPE_V = 1;
export const CUSTOM_ID = "custom";
export const FALLBACK_ID = "npc";
export const TH_ID = "moinens-talking-heads";
const TIERS = ["type", "draft", "good", "best"];
const MODES = ["batch", "fast"];
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const COL_RE = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_RECIPES = 40;
const EXPR_KEYS = ["smile", "laugh", "sad", "angry", "surprise", "shy", "worry", "determined"];
const levelsAll = (lvl) => Object.fromEntries(EXPR_KEYS.map((k) => [k, lvl]));

const A = (tier, on = true) => ({ on, tier });
/** Starter recipes (I-4 examples). Names come from lang (AIIMG.Recipes.Starter.<id>) until the GM renames them. */
export const STARTERS = Object.freeze([
  { id: "hero", starter: "hero", mode: "batch",
    assets: { portrait: A("best"), token: A("good"), depth: A("type"), parallax: A("type"), anchor: A("best"), expressions: A("good"), strip: A("good"), pose: A("good") },
    options: { [TH_ID]: { levels: levelsAll(2) } } },
  { id: "npc", starter: "npc", mode: "batch",
    assets: { portrait: A("good"), token: A("good"), depth: A("type"), anchor: A("good"), expressions: A("good"), strip: A("good") },
    options: { [TH_ID]: { levels: levelsAll(2) } } },
  { id: "extra", starter: "extra", mode: "batch",
    assets: { portrait: A("draft"), token: A("draft") }, options: {} },
  { id: "villain-vs", starter: "villain", mode: "batch",
    assets: { portrait: A("good"), anchor: A("good"), expressions: A("good"), strip: A("good"), pose: A("good") },
    options: { [TH_ID]: { levels: { ...levelsAll(0), angry: 3, surprise: 3, determined: 3 } } } },
  // phase 4 fix R-09: a thing, not a person (an obstacle, a vehicle): a picture and a token, never faces, strip or anchor
  { id: "thing", starter: "thing", mode: "batch",
    assets: { portrait: A("good"), token: A("good") }, options: {} }
]);
/** The starters of the first release: a store marked `seeded: true` was offered exactly these. */
const FIRST_STARTERS = ["hero", "npc", "extra", "villain-vs"];

/**
 * Actor types that are no person by their name (Invincible: challenge, vehicle; other systems: hazard, trap, loot ...),
 * and the starter they use while the GM has set no default for them (R-09: never "npc", which makes faces and a strip).
 */
export const TYPE_DEFAULTS = Object.freeze({ challenge: "thing", vehicle: "thing", hazard: "thing", trap: "thing", loot: "thing", party: "thing", group: "thing" });

const isObj = (o) => !!o && typeof o === "object" && !Array.isArray(o);
const jsonSafe = (o, depth = 0) => {
  if (depth > 4) return undefined;
  if (o === null || typeof o === "boolean" || typeof o === "number") return Number.isNaN(o) ? undefined : o;
  if (typeof o === "string") return o.slice(0, 200);
  if (Array.isArray(o)) return o.slice(0, 64).map((x) => jsonSafe(x, depth + 1)).filter((x) => x !== undefined);
  if (isObj(o)) {
    const out = {};
    for (const [k, v] of Object.entries(o).slice(0, 64)) {
      if (["__proto__", "constructor", "prototype"].includes(k)) continue;
      const x = jsonSafe(v, depth + 1);
      if (x !== undefined) out[k] = x;
    }
    return out;
  }
  return undefined;
};

/** One recipe cleaned (unknown fields dropped, tiers / modes checked). null without a usable id. */
export function normalizeRecipe(raw) {
  if (!isObj(raw)) return null;
  const id = String(raw.id ?? "").toLowerCase();
  if (!ID_RE.test(id)) return null;
  const assets = {};
  for (const [col, a] of Object.entries(isObj(raw.assets) ? raw.assets : {})) {
    if (!COL_RE.test(col) || !isObj(a)) continue;
    assets[col] = { on: !!a.on, tier: TIERS.includes(a.tier) ? a.tier : "type" };
  }
  const options = {};
  for (const [mod, o] of Object.entries(isObj(raw.options) ? raw.options : {})) {
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(mod) || !isObj(o)) continue;
    options[mod] = jsonSafe(o) ?? {};
  }
  const r = { id, name: String(raw.name ?? "").trim().slice(0, 60), mode: MODES.includes(raw.mode) ? raw.mode : "batch", assets, options };
  if (typeof raw.starter === "string" && /^[a-z-]{1,20}$/.test(raw.starter)) r.starter = raw.starter;
  return r;
}

const clone = (o) => JSON.parse(JSON.stringify(o));
/** The starters as stored recipes. */
export const starterRecipes = () => STARTERS.map((s) => normalizeRecipe(clone(s)));

/**
 * The stored value (any shape) -> a clean store. An empty / never-seeded store gets the starters (once: `seeded`), so a
 * GM who deletes a starter does not get it back. Defaults point only at recipes that exist.
 */
export function normalizeStore(raw) {
  const src = isObj(raw) ? raw : {};
  const list = [];
  const seen = new Set();
  for (const r of Array.isArray(src.list) ? src.list : []) {
    const n = normalizeRecipe(r);
    if (!n || seen.has(n.id) || list.length >= MAX_RECIPES) continue;
    seen.add(n.id); list.push(n);
  }
  // `seeded` = the starter ids already offered (old stores: true = the first four). A starter is offered once: a new one
  // (a later release) is added to an old store, one the GM deleted never comes back
  const offered = new Set(Array.isArray(src.seeded) ? src.seeded.filter((x) => typeof x === "string") : src.seeded ? FIRST_STARTERS : []);
  for (const s of starterRecipes()) if (!offered.has(s.id) && !seen.has(s.id) && list.length < MAX_RECIPES) { seen.add(s.id); list.push(s); }
  const defaults = {};
  for (const [type, id] of Object.entries(isObj(src.defaults) ? src.defaults : {})) {
    if (/^[A-Za-z0-9_-]{1,40}$/.test(type) && seen.has(id)) defaults[type] = id;
  }
  return { v: RECIPE_V, seeded: [...new Set([...offered, ...STARTERS.map((x) => x.id)])], list, defaults };
}

export const getRecipe = (store, id) => store?.list?.find((r) => r.id === id) ?? null;

/**
 * The recipe a row uses: the store default of its actor type, else the type's own starter (a challenge or a vehicle is
 * a thing: no faces; R-09), else "npc", else the first recipe. A thing type whose "thing" recipe the GM deleted gets
 * "extra" (portrait + token only), never the NPC's faces.
 */
export function recipeFor(store, actorType) {
  const s = store ?? normalizeStore(null);
  const set = getRecipe(s, s.defaults?.[actorType]);
  if (set) return set;
  if (TYPE_DEFAULTS[actorType]) return getRecipe(s, TYPE_DEFAULTS[actorType]) ?? getRecipe(s, "extra") ?? null;
  return getRecipe(s, FALLBACK_ID) ?? s.list[0] ?? null;
}

/** Does the recipe make this asset? */
export const wants = (recipe, column) => !!recipe?.assets?.[column]?.on;
/**
 * Bugfix H-14: a gap the row's recipe does not make ("Rzecz (bez twarzy)" makes no anchor, no expressions) is not a
 * gap on the board: it reads "Poza przepisem", not "Brak" / "0/8", and is not offered for selection. Only planned
 * columns (the ones recipes cover); a manual column, a ready / running / failed cell and a row without a recipe show as
 * they are. Pure.
 */
export const unwanted = (column, recipe, state) =>
  !!recipe && !column?.manual && !!column?.plan && !wants(recipe, column.key) && (state === "missing" || state === "stale");
/** The tier of an asset under the recipe ("type" = Własne). */
export const tierOf = (recipe, column) => recipe?.assets?.[column]?.tier ?? "type";
/** The module options of a recipe ({} when none). */
export const optionsOf = (recipe, moduleId) => (isObj(recipe?.options?.[moduleId]) ? recipe.options[moduleId] : {});

/** Insert or replace a recipe (by id). Returns a new store; throws on an invalid recipe or a full store. */
export function upsertRecipe(store, recipe) {
  const r = normalizeRecipe(recipe);
  if (!r) throw new Error("recipe: invalid");
  const s = normalizeStore(store);
  const i = s.list.findIndex((x) => x.id === r.id);
  if (i < 0 && s.list.length >= MAX_RECIPES) throw new Error("recipe: too many");
  const list = [...s.list];
  if (i < 0) list.push(r); else list[i] = r;
  return { ...s, list };
}

/** Remove a recipe ("custom" and the last one stay). Defaults pointing at it go away. Returns a new store. */
export function removeRecipe(store, id) {
  const s = normalizeStore(store);
  if (id === CUSTOM_ID || s.list.length <= 1 || !getRecipe(s, id)) return s;
  const defaults = Object.fromEntries(Object.entries(s.defaults).filter(([, v]) => v !== id));
  return { ...s, list: s.list.filter((r) => r.id !== id), defaults };
}

/** Set (or clear with id "") the default recipe of an actor type. Returns a new store. */
export function setDefault(store, actorType, id) {
  const s = normalizeStore(store);
  const defaults = { ...s.defaults };
  if (!id || !getRecipe(s, id)) delete defaults[actorType]; else defaults[actorType] = id;
  return { ...s, defaults };
}

/** A fresh id for a copy / new recipe ("npc-2", "npc-3", ...). */
export function newRecipeId(store, base = "recipe") {
  const b = String(base).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "recipe";
  const ids = new Set((store?.list ?? []).map((r) => r.id));
  if (!ids.has(b) && ID_RE.test(b)) return b;
  for (let i = 2; i < 1000; i++) if (!ids.has(`${b}-${i}`)) return `${b}-${i}`;
  return `r-${Date.now().toString(36)}`;
}

/**
 * The "Własny" recipe as Talking Heads hands it over (built there from its genPrefs): kept as "custom", the ai-gen
 * assets of an existing "custom" (what the GM set in the recipe editor) are kept; TH's own assets and options replace
 * the old ones. Returns a new store.
 */
export function mergeCustom(store, incoming) {
  const s = normalizeStore(store);
  const inc = normalizeRecipe({ ...incoming, id: CUSTOM_ID });
  if (!inc) return s;
  const old = getRecipe(s, CUSTOM_ID);
  // first time (no "custom" yet): the ai-gen pictures at "Własne" (the image types' own settings), like the workshop today
  const aigenAssets = old?.assets ?? { portrait: A("type"), token: A("type"), depth: A("type") };
  const assets = { ...aigenAssets, ...inc.assets };
  const options = { ...(old?.options ?? {}), ...inc.options };
  return upsertRecipe(s, { ...inc, name: old?.name || inc.name, assets, options });
}
