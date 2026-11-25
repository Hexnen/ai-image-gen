// UX phase 4 (I-3, I-4): wiring of the readiness registry, the recipes store and the "Gotowość" board.
//   api.readiness  {version, STATES, register(entry), unregister(key), list(), changed(), status(actor, key?)}
//   api.recipes    {version, store(), list(), get(id), forActor(actor), save(recipe), remove(id), setDefault(type, id),
//                   saveCustom(recipe), open({id}), name(recipe), wants, tierOf, optionsOf, CUSTOM_ID}
//   api.openReadiness({source, folder, scenes})
//   api.plans      {version, list(), get(id), approve(planId, jobId), retry(planId, jobId), skip(planId, jobId), cancel(planId),
//                   remove(planId)}  (part 2, I-5: the board's chained plans; plan-engine.mjs)
// GM only (module.mjs attaches it for the GM); the recipes world setting is registered on every client.
import { MODULE_ID } from "../constants.mjs";
import { createRegistry, cellStatus, STATES, READINESS_VERSION } from "./registry.mjs";
import {
  RECIPE_SETTING, normalizeStore, getRecipe, recipeFor, upsertRecipe, removeRecipe, setDefault, mergeCustom, wants, tierOf, optionsOf, CUSTOM_ID
} from "./recipes.mjs";
import { registerAigenColumns } from "./aigen-columns.mjs";
import { recipeName } from "./recipe-name.mjs";
import { registerPlanSetting, listPlans, getPlan, approveJob, retryJob, skipJob, cancelPlan, removePlan } from "./plan-engine.mjs";

export const readinessRegistry = createRegistry({ emit: () => Hooks.callAll("moinensAiGen.readinessUpdate") });

export function registerRecipeSetting() {
  registerPlanSetting();   // part 2 (I-5): only to move old plans out of the world setting (p4fix R-06: they live in the GM's browser)
  game.settings.register(MODULE_ID, RECIPE_SETTING, {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => Hooks.callAll("moinensAiGen.recipesUpdate")
  });
}

export const recipeStore = () => { try { return normalizeStore(game.settings.get(MODULE_ID, RECIPE_SETTING)); } catch { return normalizeStore(null); } };

// one write at a time (TH's Własny sync and the editor may both write)
let chain = Promise.resolve();
function write(fn) {
  const next = chain.then(async () => {
    if (!game.user?.isGM) throw new Error("Only a GM can change recipes.");
    const s = fn(recipeStore());
    await game.settings.set(MODULE_ID, RECIPE_SETTING, s);
    return s;
  });
  chain = next.catch(() => {});
  return next;
}

export function buildReadinessApi() {
  registerAigenColumns(readinessRegistry);
  const reg = readinessRegistry;
  return {
    readiness: Object.freeze({
      version: READINESS_VERSION, STATES,
      register: (e) => reg.register(e), unregister: (k) => reg.unregister(k), list: () => reg.list(), changed: () => reg.changed(),
      /** One actor's cells: {key: status} (or one status with `key`). */
      async status(actor, key, ctx = {}) {
        const cols = key ? [reg.get(key)].filter(Boolean) : reg.list();
        const out = {};
        for (const c of cols) out[c.key] = await cellStatus(c, actor, ctx);
        return key ? out[key] ?? null : out;
      }
    }),
    recipes: Object.freeze({
      version: 1, CUSTOM_ID,
      store: recipeStore,
      list: () => recipeStore().list,
      get: (id) => getRecipe(recipeStore(), id),
      forActor: (actor) => recipeFor(recipeStore(), actor?.type),
      save: (recipe) => write((s) => upsertRecipe(s, recipe)),
      remove: (id) => write((s) => removeRecipe(s, id)),
      setDefault: (type, id) => write((s) => setDefault(s, type, id)),
      /** Talking Heads' "Własny" (built from its workshop settings). */
      saveCustom: (recipe) => write((s) => mergeCustom(s, recipe)),
      open: (o) => import("./recipes-app.mjs").then((m) => m.RecipesApp.open(o)),
      name: recipeName, wants, tierOf, optionsOf
    }),
    plans: Object.freeze({
      version: 1, list: listPlans, get: getPlan,
      approve: approveJob, retry: retryJob, skip: skipJob, cancel: cancelPlan, remove: removePlan
    }),
    openReadiness: (o) => import("./board-app.mjs").then((m) => m.ReadinessApp.open(o))
  };
}
