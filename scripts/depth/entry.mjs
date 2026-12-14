// W6-I: entry points of "Dodaj głębię" (GM only; the button is the portrait menu's entry since the menu replaced the old
// header button): `api.depth` for macros and other modules. The heavy code (window, engine, vendored library) is imported on first use.
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { UPSCALE_TYPE_KEY } from "../upscale/upscale-core.mjs";
import { sceneModeOf, sceneTypeKey } from "../scene/scene-mode.mjs";
import { depthStatusText, sceneMapOf, sceneDepth, relinkDepth, submitSceneDepthBatch, applySceneDepthBatchItem, SCENE_DEPTH_APPLY_ID, sceneDepthPickContext } from "../scene/scene-map.mjs";
import { registerBatchApply } from "../batch/external.mjs";

const openApp = (o) => import("./depth-app.mjs").then((m) => m.DepthApp.open(o));

/**
 * One depth run with ai-gen's own questions (download: file, source, size; paid: the estimate): api.depth.run and the scene
 * map's depth (scene/scene-map.mjs) both go through here. Options as api.depth.run.
 * 2026-12-09: `gen` = this run's own image model / quality / Gemini size tier / thinking (depth-settings.mjs withRunChoice);
 * the paid question is the depth window's (model, size, tier, thinking, price: depth-app.mjs confirmPaid).
 */
export async function runDepthAsked({ path, typeKey = "", document = null, depth, engine = "", gen = null, signal = null, recover = null, onStatus = null, onProgress = null, noDownload = false, maxSide = 0, tiles = false, mask = null, level = false, view = "", subject = null } = {}) {
  const [{ runDepth, isTokenPicture }, { normalizeDepth, withRunChoice }] = await Promise.all([import("./run.mjs"), import("../depth-settings.mjs")]);
  if (!typeKey && document) typeKey = resolveTypeKey(document) ?? "";
  // v3: `mask: false` = no figure mask for this run (a map has no figure), whatever the type says
  const raw = withRunChoice(depth ?? (typeKey ? getConfig(typeKey).depth : {}), { engine, gen, mask });
  const d = normalizeDepth(raw, { webgpu: !!navigator.gpu });
  const { DialogV2 } = foundry.applications.api;
  const ask = (title, text) => DialogV2.confirm({ window: { title }, content: `<p>${foundry.utils.escapeHTML(text)}</p>`, rejectClose: false, modal: true });
  return runDepth({
    path, depth: d, typeKey, signal, recover, noDownload: !!noDownload,
    // the call log's row of a free run names the document the map is for (2026-12-06)
    // (`subject` given: its own row, e.g. the automatic token depth: target "token", caller "autoTokenDepth")
    // 2026-12-09: a document's token picture is target "token" (a cut-out token's map spans its object's own relief, run.mjs)
    subject: subject ?? (document ? { uuid: document.uuid, name: document.name, target: document.documentName === "Scene" ? "scene" : isTokenPicture(path, document) ? "token" : undefined } : null),
    maxSide: Math.max(0, Math.round(Number(maxSide) || 0)), tiles: !!tiles, level: !!level, view: /^(top|indoor|outdoor|top:indoor|top:outdoor)$/.test(view) ? view : "",
    ui: {
      ...(typeof onStatus === "function" ? { status: onStatus } : {}),
      ...(typeof onProgress === "function" ? { progress: onProgress } : {}),
      confirmDownload: (items) => ask(game.i18n.localize("AIIMG.DepthRun.DlTitle"), items.map((i) => `${i.repo} ${i.dtype} ${i.sizeMB} MB`).join(", ")),
      confirmPaid: (est) => import("./depth-app.mjs").then((m) => m.confirmPaid(est))
    }
  });
}

let registered = false;
export function registerDepth() {
  if (registered) return;
  registered = true;
  Hooks.on("aiImageGen.ready", (api) => {
    if (!game.user.isGM || !api) return;
    // 2026-12-09: a scene map's depth through the Batch API: results arrive at any later start (register every time)
    try {
      registerBatchApply(SCENE_DEPTH_APPLY_ID, (a) => applySceneDepthBatchItem(a), {
        describe: (item) => ({ name: item?.meta?.name ?? "?", kind: game.i18n.localize(item?.meta?.payload?.normals ? "AIIMG.Batches.Kind.normals" : "AIIMG.Batches.Kind.depth") }),
        context: (item) => sceneDepthPickContext(item)
      });
    } catch (e) { console.error("moinens-ai-gen | scene depth batch handler", e); }
    api.depth = {
      /** 2: run() takes `document`, `engine`, `onStatus`, `onProgress`, `noDownload` (2026-12-02, Hover Portraits' "Compute
       *  depth for scene"). A caller that must never pay checks version >= 2 and passes engine: "browser".
       *  3 (2026-12-04, scene maps): run() also takes `maxSide` (read the picture, and save its map, at most that long),
       *  `tiles` (big pictures: the whole picture + overlapping tiles fitted to it; status "tile" {tile, tiles}) and
       *  `mask: false`; + `scene` (the scene map's depth by the "Scene map" type, relink). Older callers are unchanged.
       *  4 (2026-12-06): engine "runware" (Runware's depth model, its own engine; a key alone never picks it); run() takes
       *  `level` (a map drawn from an oblique camera: its sloping floor taken away, scene maps do it); a result with no relief
       *  (one value, or only a smooth slope) or an empty paid reply is rejected (codes "flat", "flatRamp", "emptyReply") and
       *  never saved.
       *  5 (2026-12-09, Nano Banana 3 for depth): run() takes `gen` ({provider, model, quality, imageSize, thinkingLevel} of
       *  this run only; imageSize "auto" = the Gemini tier from the picture's size); scene.run() takes `engine` and `gen`;
       *  scene.choose(scene) opens the run window (engine, model, tier, thinking, Now / Batch, price) and does what the GM
       *  picks; scene.submitBatch({scene, levelId, gen}) sends a scene map's depth as a batch (the CALLER asks about the cost).
       *  6 (2026-12-09, NB3 dense perception): on Nano Banana 3 a run draws NB3's metric depth (decoded exactly) and its surface
       *  normals (a second call, saved next to the map: api.depthMaps.normalsOf); run() takes `view` ("top" = a top-down battle
       *  map: the perception prompts' scene line). Other models are unchanged. */
      version: 6,
      /** Open the window, optionally on an image path and with a type's depth settings. */
      open: ({ path = "", typeKey = "" } = {}) => openApp({ path, typeKey }),
      /**
       * Run without the window; `depth` = cfg.depth (defaults when omitted). Paid / download confirmations are still asked.
       * W6-R: `signal` cancels before the paid call; `recover` = the `e.recover` of a failed generative run (or
       * {candidatePath}) saves that paid picture again without a new call.
       * v2: `document` = the image's document (its type's depth settings when `typeKey` is empty); `engine` = "browser"
       * forces the free local engine over the type's choice (never a paid call); onStatus(code, detail) / onProgress(p)
       * follow the run; `noDownload` stops with code "needsDownload" instead of asking for a model download.
       */
      run: (o = {}) => runDepthAsked(o),
      /**
       * 2026-11-29: align the image's active GENERATIVE map (or `depthPath`) to the picture. Free: no paid call, no
       * download (source = the kept paid picture in _candidates/depth, else the saved map). A warped result is saved as
       * a NEW map version and made active (the original file stays); `r.realign.saved` false = nothing changed.
       * Before / after numbers in `r.align` (summary, before, after). Never rejected: a map still off gets a warning.
       */
      realign: async ({ path, depthPath = null, typeKey = "", depth } = {}) => {
        const [{ realignDepth }, { normalizeDepth }] = await Promise.all([import("./run.mjs"), import("../depth-settings.mjs")]);
        const d = normalizeDepth(depth ?? (typeKey ? getConfig(typeKey).depth : {}), { webgpu: !!navigator.gpu });
        const r = await realignDepth({ path, depthPath, depth: d });
        import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks()).catch(() => {});
        delete r.depth; delete r.maskA;
        return r;
      },
      /** The image's active map when it is generative ({depthPath, metaPath, format, run, meta}), else null. */
      activeGenerative: (path) => import("./run.mjs").then((m) => m.activeGenerativeMap(path)),
      /**
       * D238: empty (tombstone) the kept paid pictures in _candidates/depth that nothing can use any more (rule D235 in
       * candidates.mjs); GM only. `keys` = images to look at (default: every image of this world's depth index).
       * @returns {Promise<{cleared:number, bytes:number, results:{path:string, why:string}[]}>}
       */
      sweepCandidates: ({ keys = null } = {}) => import("./run.mjs").then((m) => m.sweepDepthCandidates({ keys })),
      /**
       * Generative depth maps through the provider's Batch API (half price, later; see gen-batch.mjs). Nothing is asked
       * here: the CALLER shows the cost and gets the GM's yes first. Results go to the handler registered under `apply`.
       */
      submitBatch: async ({ depth, typeKey = "", ...o } = {}) => {
        const [{ submitGenerativeDepthBatch }, { normalizeDepth }] = await Promise.all([import("./gen-batch.mjs"), import("../depth-settings.mjs")]);
        const d = normalizeDepth(depth ?? (typeKey ? getConfig(typeKey).depth : {}), { webgpu: !!navigator.gpu });
        return submitGenerativeDepthBatch({ ...o, depth: d, typeKey });
      },
      /**
       * v3: the scene map (a level's background) and its depth by the "Scene map" type's Depth settings. See scene/scene-map.mjs:
       * src(scene, levelId), run({scene, levelId, signal, onStatus, onProgress, noDownload}) -> runDepth's result (+ src,
       * levelId; hook "moinensAiGen.sceneDepthSaved"), relink(from, to) (an image's map shown for another image of the same
       * framing: an upscale), settings() (the type's depth settings), statusText(code, data), openSettings().
       * 2026-12-08: a scene's mode picks its type (scene/scene-mode.mjs): mode(scene) -> "map" | "totm", typeOf(scene),
       * settings(scene) / openSettings(scene) of that type (no scene = the Scene map type, `typeKey`, as before).
       */
      scene: {
        typeKey: UPSCALE_TYPE_KEY,
        src: async (scene, levelId = "") => (await sceneMapOf(scene, levelId)).src,
        run: (o) => sceneDepth(o),
        /** The run window of a scene's depth (the Scenes tab's button): the GM's choice, then the run (Now) or the batch.
         *  @returns {Promise<object|null>} runDepth's result, {batch: record}, or null (closed / failed: already said) */
        choose: (scene, o = {}) => import("../scene/scene-depth-run.mjs").then((m) => m.chooseAndRunSceneDepth(scene, o)),
        submitBatch: (o) => submitSceneDepthBatch(o),
        relink: (from, to) => relinkDepth(from, to),
        mode: (scene, levelId = "") => sceneModeOf(scene, levelId),
        typeOf: (scene, levelId = "") => sceneTypeKey(scene, levelId),
        settings: (scene = null, levelId = "") => getConfig(sceneTypeKey(scene, levelId)).depth,
        /** The status line of a run's onStatus(code, data) in ai-gen's own words ("" for a code without text). */
        statusText: (code, data) => depthStatusText(code, data),
        openSettings: (scene = null, levelId = "") => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: sceneTypeKey(scene, levelId), tab: "depth" }))
      },
      probeWebGPU: () => import("./engine.mjs").then((m) => m.probeWebGPU()),
      release: () => import("./engine.mjs").then((m) => m.releaseAll())
    };
  });
}
