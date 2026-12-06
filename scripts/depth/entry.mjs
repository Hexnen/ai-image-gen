// W6-I: entry points of "Dodaj głębię" (GM only): the button next to the sheet image's wand, `api.depth` for macros and
// other modules. The heavy code (window, engine, vendored library) is imported on first use.
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { UPSCALE_TYPE_KEY } from "../upscale/upscale-core.mjs";
import { depthStatusText, sceneMapOf, sceneDepth, relinkDepth } from "../scene/scene-map.mjs";

const openApp = (o) => import("./depth-app.mjs").then((m) => m.DepthApp.open(o));

/** A real image file (not the core default icons / mystery man). */
export const hasRealImage = (img) => !!img && !/^icons\/svg\//.test(img) && !/\.svg$/i.test(img);

/** Button for a document's image, or null when depth is off for its type. */
export function depthButtonFor(doc) {
  if (!game.user.isGM) return null;
  const key = resolveTypeKey(doc);
  if (!key || !hasRealImage(doc.img)) return null;
  let on = false;
  try { on = !!getConfig(key).depth?.enabled; } catch { on = false; }
  if (!on) return null;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "aiimg-btn aiimg-depth-btn";
  b.dataset.tooltip = game.i18n.localize("AIIMG.DepthRun.Button");
  b.setAttribute("aria-label", b.dataset.tooltip);
  b.innerHTML = '<i class="fa-solid fa-layer-group"></i>';
  b.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    openApp({ path: doc.img, typeKey: key });
  });
  return b;
}

/**
 * One depth run with ai-gen's own questions (download: file, source, size; paid: the estimate): api.depth.run and the scene
 * map's depth (scene/scene-map.mjs) both go through here. Options as api.depth.run.
 */
export async function runDepthAsked({ path, typeKey = "", document = null, depth, engine = "", signal = null, recover = null, onStatus = null, onProgress = null, noDownload = false, maxSide = 0, tiles = false, mask = null, level = false } = {}) {
  const [{ runDepth }, { normalizeDepth }] = await Promise.all([import("./run.mjs"), import("../depth-settings.mjs")]);
  if (!typeKey && document) typeKey = resolveTypeKey(document) ?? "";
  let raw = depth ?? (typeKey ? getConfig(typeKey).depth : {});
  if (engine) raw = { ...raw, engine };
  // v3: `mask: false` = no figure mask for this run (a map has no figure), whatever the type says
  if (mask === false) raw = { ...raw, mask: { ...(raw?.mask ?? {}), enabled: false } };
  const d = normalizeDepth(raw, { webgpu: !!navigator.gpu });
  const { DialogV2 } = foundry.applications.api;
  const ask = (title, text) => DialogV2.confirm({ window: { title }, content: `<p>${foundry.utils.escapeHTML(text)}</p>`, rejectClose: false, modal: true });
  return runDepth({
    path, depth: d, typeKey, signal, recover, noDownload: !!noDownload,
    // the call log's row of a free run names the document the map is for (2026-12-06)
    subject: document ? { uuid: document.uuid, name: document.name, target: document.documentName === "Scene" ? "scene" : undefined } : null,
    maxSide: Math.max(0, Math.round(Number(maxSide) || 0)), tiles: !!tiles, level: !!level,
    ui: {
      ...(typeof onStatus === "function" ? { status: onStatus } : {}),
      ...(typeof onProgress === "function" ? { progress: onProgress } : {}),
      confirmDownload: (items) => ask(game.i18n.localize("AIIMG.DepthRun.DlTitle"), items.map((i) => `${i.repo} ${i.dtype} ${i.sizeMB} MB`).join(", ")),
      confirmPaid: (est) => ask(game.i18n.localize("AIIMG.DepthRun.PaidTitle"), `${est.modelLabel}: ~$${(est.usd ?? 0).toFixed(3)}`)
    }
  });
}

let registered = false;
export function registerDepth() {
  if (registered) return;
  registered = true;
  Hooks.on("aiImageGen.ready", (api) => {
    if (!game.user.isGM || !api) return;
    api.depth = {
      /** 2: run() takes `document`, `engine`, `onStatus`, `onProgress`, `noDownload` (2026-12-02, Hover Portraits' "Compute
       *  depth for scene"). A caller that must never pay checks version >= 2 and passes engine: "browser".
       *  3 (2026-12-04, scene maps): run() also takes `maxSide` (read the picture, and save its map, at most that long),
       *  `tiles` (big pictures: the whole picture + overlapping tiles fitted to it; status "tile" {tile, tiles}) and
       *  `mask: false`; + `scene` (the scene map's depth by the "Scene map" type, relink). Older callers are unchanged.
       *  4 (2026-12-06): engine "runware" (Runware's depth model, its own engine; a key alone never picks it); run() takes
       *  `level` (a map drawn from an oblique camera: its sloping floor taken away, scene maps do it); a result with no relief
       *  (one value, or only a smooth slope) or an empty paid reply is rejected (codes "flat", "flatRamp", "emptyReply") and
       *  never saved. */
      version: 4,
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
       */
      scene: {
        typeKey: UPSCALE_TYPE_KEY,
        src: async (scene, levelId = "") => (await sceneMapOf(scene, levelId)).src,
        run: (o) => sceneDepth(o),
        relink: (from, to) => relinkDepth(from, to),
        settings: () => getConfig(UPSCALE_TYPE_KEY).depth,
        /** The status line of a run's onStatus(code, data) in ai-gen's own words ("" for a code without text). */
        statusText: (code, data) => depthStatusText(code, data),
        openSettings: () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: UPSCALE_TYPE_KEY, tab: "depth" }))
      },
      probeWebGPU: () => import("./engine.mjs").then((m) => m.probeWebGPU()),
      release: () => import("./engine.mjs").then((m) => m.releaseAll())
    };
  });
}
