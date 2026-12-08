// Map variants, the always-loaded part (ready, GM): one image type per variant ("Map variant: Night" …, own group in the types
// window: each variant's prompt, model, quality and style references are edited there like any type's) and `api.variants`.
// Everything else loads on demand: variant-app.mjs (window), variant-flow.mjs (the run), variant-core.mjs (rules).
import { MODULE_ID } from "../constants.mjs";
import { VARIANT_PRESETS, variantTypeKey, variantPrompt } from "./variant-core.mjs";

/** ready (GM): the types + api.variants. */
export function registerVariants(api) {
  if (!game.user?.isGM || !api) return;
  for (const preset of VARIANT_PRESETS) {
    try {
      api.imageTypes.registerImageType({
        key: variantTypeKey(preset), label: `AIIMG.Variant.Type.${preset}`, group: "AIIMG.Variant.Group", owner: MODULE_ID,
        // a variant keeps the map's framing (its depth is carried over) and is made at 1×: Upscale / Depth do nothing for it
        hideTabs: ["upscale", "depth"],
        // the sent picture is the edit image (full size); the type's own references are style pictures (shrunk)
        defaults: { promptTemplate: variantPrompt(preset), width: 2048, height: 2048, quality: "medium", refPurpose: "max", refMaxEdge: 768,
          output: { maxEdge: 4096, format: "webp", quality: 0.92 } }
      });
    } catch (e) { console.error(`${MODULE_ID} | variant type ${preset}`, e); }
  }
  const flow = () => import("./variant-flow.mjs");
  const sceneOf = (s) => s ?? globalThis.canvas?.scene ?? null;
  api.variants = {
    presets: VARIANT_PRESETS,
    typeKey: variantTypeKey,
    /** The window (viewed scene by default; {scene, levelId}). */
    open: (o = {}) => import("./variant-app.mjs").then((m) => m.VariantApp.open(o)),
    /** The level's list: {levelId, current, record, active, entries}. */
    list: (scene, levelId) => flow().then((m) => m.variantsOf(sceneOf(scene), levelId)),
    /** Plan + price, nothing sent ({preset, levelId, hint, split, context, apply, mode}). */
    prepare: (scene, o) => flow().then((m) => m.prepareVariant(sceneOf(scene), o)),
    /** Start the job of a prepared variant, then `run` (PAID, Now) or `batch` (PAID, Batch). */
    start: (prep, o) => flow().then((m) => m.startVariant(prep, o)),
    run: (scene, o) => flow().then((m) => m.runVariant(sceneOf(scene), o)),
    batch: (scene) => flow().then((m) => m.sendVariantBatch(sceneOf(scene))),
    /** All tiles in (e.g. a batch came back): stitch + add to the list (+ show it when asked). */
    finish: (scene, o) => flow().then((m) => m.finishVariant(sceneOf(scene), o)),
    /** Set an entry as the level's map ({levelId, id: "base" | item id, or path}). */
    show: (scene, o) => flow().then((m) => m.switchVariant(sceneOf(scene), o)),
    /** Back to the original. */
    restore: (scene, o = {}) => flow().then((m) => m.switchVariant(sceneOf(scene), { ...o, id: "base" })),
    remove: (scene, o) => flow().then((m) => m.removeVariant(sceneOf(scene), o)),
    discardJob: (scene) => flow().then((m) => m.discardVariantJob(sceneOf(scene))),
    job: (scene) => flow().then((m) => m.variantJob(sceneOf(scene)))
  };
}
