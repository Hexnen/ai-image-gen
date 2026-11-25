// UX phase 4 (I-3, I-4): wiring of the readiness registry, the recipes store and the "Gotowość" board.
//   api.readiness  {version, STATES, register(entry), unregister(key), list(), changed(), status(actor, key?)}
//   api.recipes    {version, store(), list(), get(id), forActor(actor), save(recipe), remove(id), setDefault(type, id),
//                   saveCustom(recipe), open({id}), name(recipe), wants, tierOf, optionsOf, CUSTOM_ID}
//   api.openReadiness({source, folder, scenes})
// GM only (module.mjs attaches it for the GM); the recipes world setting is registered on every client.
import { MODULE_ID } from "../constants.mjs";
import { createRegistry, cellStatus, STATES, READINESS_VERSION } from "./registry.mjs";
import {
  RECIPE_SETTING, normalizeStore, getRecipe, recipeFor, upsertRecipe, removeRecipe, setDefault, mergeCustom, wants, tierOf, optionsOf, CUSTOM_ID
} from "./recipes.mjs";
import { registerAigenColumns } from "./aigen-columns.mjs";
import { recipeName } from "./recipe-name.mjs";

export const readinessRegistry = createRegistry({ emit: () => Hooks.callAll("moinensAiGen.readinessUpdate") });

export function registerRecipeSetting() {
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
      async status(actor, key) {
        const cols = key ? [reg.get(key)].filter(Boolean) : reg.list();
        const out = {};
        for (const c of cols) out[c.key] = await cellStatus(c, actor);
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
    openReadiness: (o) => import("./board-app.mjs").then((m) => m.ReadinessApp.open(o))
  };
}
