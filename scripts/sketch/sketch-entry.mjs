// 2026-12-08 "Mapa ze szkicu": the image type and `api.sketch` (GM only). Everything heavy is loaded on demand.
// api.sketch is the layout API a tool layer (the planned Claude agent that builds the sketch) drives; README "Map from
// a sketch". Pure parts (readLayout, builders, schematic ops, mapping) are re-exported for it as `api.sketch.lib`.
import { SKETCH_TYPE_KEY, SKETCH_PROMPT, SKETCH_TYPE_DEFAULTS, isLegacySketchPrompt } from "./sketch-render.mjs";
import { installSketchDashes } from "./sketch-canvas.mjs";
import { registerBatchApply } from "../batch/external.mjs";
import { SKETCH_APPLY_ID } from "../constants.mjs";

export const SKETCH_API_VERSION = 1;

/** ready (GM): register the "Map from sketch" type (its Image tab: provider, model, size, quality, prompt, style refs). */
export function registerSketch(api) {
  // every page: ground areas and things overhead get the schematic's dashed outline on the canvas (sketch-canvas.mjs)
  installSketchDashes();
  if (!game.user?.isGM) return;
  // the "Sketch height" field in the Wall / Drawing / Tile settings (central perspective by hand; sketch-config.mjs)
  import("./sketch-config.mjs").then((m) => m.installHeightFields()).catch((e) => console.warn("moinens-ai-gen | sketch height field", e));
  try {
    api.imageTypes.registerImageType({
      key: SKETCH_TYPE_KEY, label: "AIIMG.Sketch.TypeLabel", group: "AIIMG.Upscale.Group", owner: "moinens-ai-gen",
      // the sent schematic is the edit picture (full size); the type's own references are style references (shrunk);
      // model: Nano Banana 3 (owner 2026-12-08; sketch-render.mjs SKETCH_TYPE_DEFAULTS)
      defaults: SKETCH_TYPE_DEFAULTS
    });
  } catch (e) { console.error("moinens-ai-gen | sketch type", e); }
  // a saved template equal to an earlier default becomes the current default (its legend knew fewer marks); own ones stay
  import("../config-store.mjs").then((cs) => cs.patchSavedConfig(SKETCH_TYPE_KEY, (s) => (isLegacySketchPrompt(s.promptTemplate) ? { promptTemplate: SKETCH_PROMPT } : null)))
    .then((done) => done && console.info("moinens-ai-gen | Map from sketch: old default prompt template replaced by the new default"))
    .catch((e) => console.warn("moinens-ai-gen | sketch prompt migration", e));
  const flow = () => import("./sketch-flow.mjs");
  const sceneOf = (s) => s ?? globalThis.canvas?.scene ?? null;
  // 2026-12-09 batch paintings: results arrive at any later start (any GM page the batch machinery picks): register every time
  try {
    registerBatchApply(SKETCH_APPLY_ID, (a) => flow().then((m) => m.applySketchBatchItem(a)), {
      describe: (item) => ({ name: game.scenes?.get?.(item?.meta?.payload?.sceneId)?.name ?? item?.meta?.name ?? "?", kind: game.i18n.localize("AIIMG.Sketch.Title") }),
      open: ({ item }) => { const scene = game.scenes?.get?.(item?.meta?.payload?.sceneId); if (scene) import("./sketch-app.mjs").then((m) => m.openSketch({ scene })); else ui.notifications.warn(game.i18n.localize("AIIMG.Sketch.Err.sceneGone")); },
      openLabel: game.i18n.localize("AIIMG.Sketch.OpenWindow"),
      context: (item) => flow().then((m) => m.sketchPickContext(item))
    });
  } catch (e) { console.error("moinens-ai-gen | sketch batch handler", e); }
  api.sketch = {
    version: SKETCH_API_VERSION,
    typeKey: SKETCH_TYPE_KEY,
    /** The window (viewed scene by default). */
    open: (o = {}) => import("./sketch-app.mjs").then((m) => m.openSketch(o)),
    /** The layout model of a scene's level (walls, lights, labelled shapes; canvas px). */
    readLayout: (scene, o) => flow().then((m) => m.layoutOf(sceneOf(scene), o)),
    /** The same, as one text line per document in grid squares (for a model to read back). */
    summary: async (scene, o) => { const [m, L] = await Promise.all([flow(), import("./sketch-layout.mjs")]); return L.layoutSummary(await m.layoutOf(sceneOf(scene), o)); },
    /** Add walls / lights / labelled shapes ({walls, lights, objects}; units "px" or "squares"). -> new ids per class */
    apply: (scene, spec, o) => flow().then((m) => m.applySpec(sceneOf(scene), spec, o)),
    /** The schematic PNG the model would get ({width, height, grid, lights}) -> {blob, frame, layout, square}. */
    renderSchematic: (scene, o) => flow().then((m) => m.renderSchematic(sceneOf(scene), o)),
    /** Price and size of one painting (no call). */
    estimate: (scene, o) => flow().then((m) => m.estimateSketch(sceneOf(scene), o)),
    /**
     * Paint (PAID). {mode: "fast"} (default): opens the picker -> {path, raw, cost, drift, transparent, stretched, state};
     * {mode: "batch"}: the Batch API (half price, within 24 h; applied when it arrives) -> {mode: "batch", batch, count}.
     * {provider, model}: this run's model (default: the type's).
     */
    paint: (scene, o) => flow().then((m) => m.paintFromSketch(sceneOf(scene), o)),
    /** Undo a painting (earlier map and the placeholders back). */
    restore: (scene) => flow().then((m) => m.restoreSketch(sceneOf(scene))),
    /** The scene's paint view {mode: "flat" | "perspective", strength, cx, cy} (scene flag sketchView). */
    view: (scene) => import("./sketch-layout.mjs").then((L) => L.viewOf(sceneOf(scene))),
    /** Set the paint view (merged into the current one, cleaned up; GM). -> the view saved */
    setView: async (scene, v = {}) => {
      const L = await import("./sketch-layout.mjs"), sc = sceneOf(scene);
      const view = L.normalizeView({ ...L.viewOf(sc), ...v });
      await sc.update({ [`flags.moinens-ai-gen.${L.VIEW_FLAG}`]: view });
      return view;
    },
    /** Set (squares) or clear (null) the perspective height of a wall / placeholder document (its own flag). */
    setHeight: async (doc, height) => {
      const [C, L] = await Promise.all([import("./sketch-config.mjs"), import("./sketch-layout.mjs")]);
      const path = C.heightPath(doc);
      if (!path) throw new Error("Not a sketch wall or placeholder.");
      await doc.update({ [path]: L.explicitHeight(height) });
      return L.explicitHeight(height);
    },
    /** The scene's paint state (flag) or null. */
    state: (scene) => flow().then((m) => m.sketchState(sceneOf(scene))),
    /**
     * The sketch agent (2026-12-08): an AI that builds / edits the sketch with tools (sketch/agent/). open({scene}) = its
     * window; get() = {openSession(scene), check(scene), undo(scene), canUndo(scene), harness, pack, testHooks}.
     */
    agent: {
      open: (o = {}) => import("./agent/agent-app.mjs").then((m) => m.openSketchAgent({ scene: sceneOf(o.scene) })),
      get: () => import("./agent/agent-api.mjs").then((m) => m.getSketchAgent())
    },
    /** Pure helpers: sketch-layout.mjs, sketch-frame.mjs, sketch-render.mjs, sketch-persp.mjs. */
    lib: () => Promise.all([import("./sketch-layout.mjs"), import("./sketch-frame.mjs"), import("./sketch-render.mjs"), import("./sketch-persp.mjs")]).then(([a, b, c, d]) => ({ ...a, ...b, ...c, ...d }))
  };
}
