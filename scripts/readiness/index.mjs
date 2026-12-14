// UX phase 4 (I-3, I-4): wiring of the readiness registry, the recipes store and the "Gotowość" board.
//   api.readiness  {version, STATES, register(entry), unregister(key), list(), changed(), status(actor, key?)}
//   api.recipes    {version, store(), list(), get(id), forActor(actor), save(recipe), remove(id), setDefault(type, id),
//                   saveCustom(recipe), open({id}), name(recipe), wants, tierOf, optionsOf, CUSTOM_ID}
//   api.openReadiness({source, folder, scenes, actor})   actor = uuid: that character's genealogy tree
//   portrait menu "charTree": the same tree, from the AI button on the actor sheet's portrait
//   api.plans      {version, list(), get(id), approve(planId, jobId), retry(planId, jobId), skip(planId, jobId), cancel(planId),
//                   remove(planId)}  (part 2, I-5: the board's chained plans; plan-engine.mjs)
// GM only (module.mjs attaches it for the GM); the recipes world setting is registered on every client.
import { MODULE_ID } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { createRegistry, cellStatus, STATES, READINESS_VERSION } from "./registry.mjs";
import {
  RECIPE_SETTING, normalizeStore, getRecipe, recipeFor, upsertRecipe, removeRecipe, setDefault, mergeCustom, wants, tierOf, optionsOf, CUSTOM_ID
} from "./recipes.mjs";
import { registerAigenColumns } from "./aigen-columns.mjs";
import { recipeName } from "./recipe-name.mjs";
import { registerPlanSetting, listPlans, getPlan, approveJob, retryJob, skipJob, cancelPlan, removePlan } from "./plan-engine.mjs";
import { serial as makeSerial, timedWrite } from "../sync/doc-write.mjs";
import { worldOp } from "../sync/world-store.mjs";

export const readinessRegistry = createRegistry({ emit: () => Hooks.callAll("moinensAiGen.readinessUpdate") });

export function registerRecipeSetting() {
  registerPlanSetting();   // part 2 (I-5): only to move old plans out of the world setting (p4fix R-06: they live in the GM's browser)
  game.settings.register(MODULE_ID, RECIPE_SETTING, {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => Hooks.callAll("moinensAiGen.recipesUpdate")
  });
}

export const recipeStore = () => normalizeStore(settingGet(RECIPE_SETTING, null));

// one write at a time (TH's Własny sync and the editor may both write)
const serial = makeSerial();   // C6: sync/doc-write.mjs
/** Bughunt r5: wait for another GM client's write before checking ours stuck (tests set 0). */
export const recipeTuning = { verifyMs: 800 };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function write(fn) {
  return serial(async () => {
    if (!game.user?.isGM) throw new Error("Only a GM can change recipes.");
    let s = fn(recipeStore());
    await timedWrite(game.settings.set(MODULE_ID, RECIPE_SETTING, s));   // P20 D113 (F18)
    // Bughunt r5: the setting is written whole, so another GM client writing at the same moment (from its own older
    // copy) can erase this change. Re-read after a round trip and apply the change again onto the fresh store if it
    // is missing (fn is idempotent: applied to a store that has the change, it returns the same store).
    for (let k = 0; k < 3 && recipeTuning.verifyMs; k++) {
      await new Promise((r) => setTimeout(r, recipeTuning.verifyMs));
      const fresh = recipeStore();
      const again = fn(fresh);
      if (same(again, fresh)) break;
      s = again;
      await timedWrite(game.settings.set(MODULE_ID, RECIPE_SETTING, s));
    }
    return s;
  });
}

/**
 * Cleanup AIG-4: a recipe change is an op of the one writer (the active GM's acting page, moinen-sync S6 via sync/world-store.mjs),
 * applied to the store as it is THEN; `fn` (the same change) is the old local path: write() with its re-read + re-apply (node, no
 * writer elected yet).
 */
function recipeOp(name, args, fn) {
  if (!game.user?.isGM) return Promise.reject(new Error("Only a GM can change recipes."));
  let here = false;
  return worldOp(RECIPE_SETTING, name, args, { local: () => { here = true; return write(fn); } }).then((s) => (here ? s : normalizeStore(s)));
}

/** The AI button on a portrait opens this character's tree (world actors with an image type; a token's actor = its base). */
function registerTreeEntry() {
  const baseOf = (doc) => (doc?.documentName === "Actor" && !doc.pack ? game.actors.get(doc.id ?? "") ?? null : null);
  import("../portrait-menu.mjs").then(({ registerPortraitAction }) => registerPortraitAction({
    id: "charTree", order: 5, icon: "fa-solid fa-sitemap", label: "AIIMG.PortraitMenu.Tree",
    visible: (doc) => !!game.user?.isGM && !!baseOf(doc) && !!resolveTypeKey(baseOf(doc)),
    run: (doc) => import("./board-app.mjs").then((m) => m.ReadinessApp.open({
      actor: baseOf(doc).uuid,
      // an unlinked token's sheet: the tree is the base actor's, and says what the token itself shows
      token: doc.isToken ? { name: doc.token?.name ?? doc.name, img: doc.img, src: doc.token?.texture?.src ?? "" } : null
    }))
  })).catch((e) => console.warn(`${MODULE_ID} | character tree entry`, e));
}

export function buildReadinessApi() {
  registerAigenColumns(readinessRegistry);
  registerTreeEntry();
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
      save: (recipe) => recipeOp("save", { recipe }, (s) => upsertRecipe(s, recipe)),
      remove: (id) => recipeOp("remove", { id }, (s) => removeRecipe(s, id)),
      setDefault: (type, id) => recipeOp("setDefault", { type, id }, (s) => setDefault(s, type, id)),
      /** Talking Heads' "Własny" (built from its workshop settings). */
      saveCustom: (recipe) => recipeOp("saveCustom", { recipe }, (s) => mergeCustom(s, recipe)),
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
