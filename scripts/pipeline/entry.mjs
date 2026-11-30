// 2026-11-30 character pipeline: start-up wiring (GM). api.characterFlow (the chargen "Dalej" button of other modules),
// api.pipeline (status / open), the Pracownia job source, the B3 listener (a depth map saved after the cutout reaches
// the Talking Heads bust) and D4 (a new scene's token parallax follows the world setting).
import { MODULE_ID } from "../constants.mjs";
import { sheetDescription } from "../readiness/rows.mjs";

/**
 * The opening description of a character's first portrait: the caller's own text (a system module knows its sheet
 * best), else the actor's name + the prose of its sheet (appearance / biography), as the readiness board does.
 */
export function characterDescription(actor, given = "") {
  const g = String(given ?? "").trim();
  if (g) return g;
  const sheet = sheetDescription(actor?.system ?? {}, { type: actor?.type ?? "" }).text;
  return [actor?.name ?? "", sheet].filter(Boolean).join(". ");
}

/** ready (GM): attach to the api and register listeners. */
export function registerPipeline(api) {
  if (!game.user?.isGM) return;
  /**
   * The character flow (dev/ux-character-flow.md §3.3): the generate dialog for an actor's portrait, its description
   * made from the sheet (or `description`), "Teraz" for the first portrait (D2) and the pipeline row of its type.
   */
  api.characterFlow = async (actor, { description = "" } = {}) => {
    const { GenerateDialog } = await import("../generate-dialog.mjs");
    return GenerateDialog.open(actor, { target: "portrait", description: characterDescription(actor, description), fresh: true });
  };
  api.pipeline = {
    list: () => import("./pipeline-run.mjs").then((m) => m.listRuns().map((r) => ({ id: r.id, uuid: r.uuid, name: r.name, finished: r.finished, steps: r.steps.map((s) => ({ id: s.id, state: s.state, reason: s.reason, note: s.note, cost: s.cost })) }))),
    open: (idOrUuid) => import("./pipeline-app.mjs").then((m) => m.PipelineApp.open(idOrUuid)),
    start: (o) => import("./pipeline-run.mjs").then((m) => m.startPipeline(o))
  };
  import("./pipeline-run.mjs").then((m) => m.registerPipelineJobs()).catch((e) => console.warn(`${MODULE_ID} | pipeline jobs`, e));
  // B3: a depth map saved for a portrait after its cutout became the Talking Heads bust
  Hooks.on("moinensAiGen.depthSaved", (e) => { import("../cutout/cutout-flow.mjs").then((m) => m.onDepthSaved(e)).catch((err) => console.warn(`${MODULE_ID} | depthSaved`, err)); });
}

/**
 * D4 (init, every client: the creating client runs it): a NEW scene's token parallax follows the world setting instead
 * of starting off (existing scenes keep what they have; a scene created with its own value keeps it).
 */
export function registerSceneDefault() {
  Hooks.on("preCreateScene", (scene, data) => {
    try {
      if (foundry.utils.hasProperty(data ?? {}, `flags.${MODULE_ID}.tokenParallax`)) return;
      if (game.settings.get(MODULE_ID, "tokenParallax") === false) return;
      scene.updateSource({ [`flags.${MODULE_ID}.tokenParallax`]: true });
    } catch (e) { console.warn(`${MODULE_ID} | new scene token parallax`, e); }
  });
}
