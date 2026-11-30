// 2026-11-30 character pipeline: start-up wiring (GM). api.characterFlow (the chargen "Dalej" button of other modules),
// api.pipeline (status / open), the Pracownia job source, the B3 listener (a depth map saved after the cutout reaches
// the Talking Heads bust) and D4 (a new scene's token parallax follows the world setting).
import { MODULE_ID } from "../constants.mjs";
import { sheetDescription } from "../readiness/rows.mjs";
import { figureState } from "../background/background-core.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { kindOfTypeKey } from "../tiers.mjs";
import { portraitProblem } from "./current-core.mjs";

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

/** Cheap, synchronous: does the portrait menu offer "Złóż ponownie z tłem" for this document? */
function recompositeVisible(doc) {
  if (!game.user?.isGM || doc?.documentName !== "Actor") return false;
  const g = (k) => doc.getFlag(MODULE_ID, k);
  const st = figureState(g("figure"), g("composite"), doc.img);
  if (st === "composite" || st === "original") return true;
  const c = g("cutout");
  const bare = (p) => String(p ?? "").split(/[?#]/)[0];
  return !!(c?.path && c?.src && bare(c.src) === bare(doc.img));
}

/**
 * Cheap, synchronous: does the portrait menu offer "Uruchom potok na obecnym portrecie"? (GM, an actor whose image type
 * is a portrait type: the same rule as the pipeline itself, pipeline-run.mjs pipelineApplies). D65.
 */
function currentVisible(doc) {
  if (!game.user?.isGM || doc?.documentName !== "Actor") return false;
  try { const k = resolveTypeKey(doc); return !!k && kindOfTypeKey(k) === "portrait"; } catch { return false; }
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
    start: (o) => import("./pipeline-run.mjs").then((m) => m.startPipeline(o)),
    /**
     * Run the pipeline on the actor's CURRENT portrait (no new picture). Free steps run; paid steps wait for a click
     * unless `approved` ({stepId: USD}) covers them; `ask: true` = the menu's flow (asks first when a step is paid).
     */
    current: (actor, { approved = {}, ask = false, open = true } = {}) => import("./pipeline-run.mjs").then((m) => m.runCurrent(actor, { approved, ask, open })),
    /** What a current-portrait run would do (nothing runs): {source, src, steps:[{id, on, reason, paid, price, mode}]}. */
    currentPlan: (actor) => import("./pipeline-run.mjs").then(async (m) => {
      const p = await m.currentPreview(actor);
      return { ok: p.cur.ok, reason: p.cur.reason, source: p.cur.kind, src: p.cur.src, keepComposite: p.cur.keepComposite, depthReused: !!p.current?.haveDepth, steps: p.plan.map((s) => ({ id: s.id, on: s.on, reason: s.reason, paid: s.paid, price: s.price, ...(s.mode ? { mode: s.mode } : {}) })) };
    })
  };
  // "Uruchom potok na obecnym portrecie" (dev/ux-character-flow.md §14): the pipeline on the portrait the actor has now
  import("../portrait-menu.mjs").then(({ registerPortraitAction }) => registerPortraitAction({
    id: "pipelineCurrent", order: 17, icon: "fa-solid fa-diagram-next", label: "AIIMG.Pipe.Cur.Menu",
    visible: (doc) => currentVisible(doc),
    disabled: (doc) => { const why = portraitProblem(doc?.img); return why ? `AIIMG.Pipe.Cur.Why.${why}` : ""; },
    run: (doc) => import("./pipeline-run.mjs").then((m) => m.runCurrent(doc))
  })).catch((e) => console.warn(`${MODULE_ID} | current pipeline entry`, e));
  import("./pipeline-run.mjs").then((m) => m.registerPipelineJobs()).catch((e) => console.warn(`${MODULE_ID} | pipeline jobs`, e));
  // phase 2: the background composite. "Złóż ponownie z tłem" in the portrait menu (an actor portrait with a figure of
  // its current picture: a composite, the original it was cut from, or a manual cutout of it) + api.background
  import("../portrait-menu.mjs").then(({ registerPortraitAction }) => registerPortraitAction({
    id: "recomposite", order: 19, icon: "fa-solid fa-mountain-sun", label: "AIIMG.Bg.Menu",
    visible: (doc) => recompositeVisible(doc),
    run: (doc) => import("../background/background-app.mjs").then((m) => m.BackgroundApp.open(doc))
  })).catch((e) => console.warn(`${MODULE_ID} | recomposite entry`, e));
  api.background = {
    /** {figure, background, composite} records of an actor (flags). */
    records: (actor) => import("../background/background-flow.mjs").then((m) => m.recordsOf(actor)),
    /** The figure (original, cutout without background, its depth) of the actor's current portrait, or null. Talking Heads / edits use this. */
    figureOf: (actor) => import("../background/background-flow.mjs").then((m) => m.figureForDoc(actor)),
    /** D7: {blob, key, src} of the figure flattened on a key colour, for an edit / expression reference; null when the picture has no figure. */
    figureReference: (actor, src) => import("../background/background-flow.mjs").then((m) => m.figureReferenceBlob(actor, src)),
    /** Open "Złóż ponownie z tłem" for an actor. */
    open: (actor) => import("../background/background-app.mjs").then((m) => m.BackgroundApp.open(actor))
  };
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
