// Generative depth through the provider's Batch API (half price, results within 24 h; OpenAI gpt-image-2.5 and Gemini;
// gpt-image-2.6 has no Batch API). The request is the SAME as the sync engine's (generative.mjs): genDepthConfig size /
// model / quality, genPrompt (style prefix when a style example is sent), references [source, style example] at the
// GEN_REF_PURPOSE / GEN_STYLE_PURPOSE tier. Measured 2026-11-24 (Talking Heads, Rudy): GPT Image 2.5 Sunburst low in a
// batch = $0.0067 a map at 720×1280, silhouette IoU 0.975-0.984 against the cutout.
//
// Nothing is post-processed here: every result goes to the caller's handler (registerBatchApply, `apply` id) with the
// provider's bytes saved losslessly under `saveTo`. The handler turns it into a map with runDepth({recover: {candidatePath}})
// (no new call, no cost). The caller is responsible for showing the cost and getting the GM's yes BEFORE this is called.
//
// The planning part is pure (Node tests: dev/test-depth-gen-batch.mjs); Foundry / network code comes in through `deps`
// and is imported lazily, so the module loads in Node.
import { genDepthConfig, genPrompt, genNormalsPrompt, perceptionOf, GEN_REF_PURPOSE, GEN_STYLE_PURPOSE } from "./generative.mjs";
import { DEPTH_CANDIDATE_DIR, NORMALS_CANDIDATE_DIR } from "./candidates.mjs";

// v7 (2026-12-09, NB3 dense perception): a Nano Banana 3 line asks for its metric depth (genPrompt), and a caller that opts in
// (`normals: true`: the scene map) gets a SECOND line per item for the surface normals: id `<id>-n`, the same source, its own
// prompt, saved under the depth line's `<stem>.<run>` in NORMALS_CANDIDATE_DIR (payload `normals: true`). Whichever line is
// applied second joins them (run.mjs: runDepth recover finds the normals picture by name; attachNormals adds late normals).
// Late normals get the map's own geometry (2026-12-09): a warped map keeps its align warp (`_warp.json`, sidecar align.warpFile),
// and attachNormals replays it for every version of that run (an "Align to picture" version: its source's normals + its own warp).
// A batch line has no lossless-PNG field (generateContent; none verified with a real key): the decoder takes what comes.
/** Suffix of a normals line's id. */
export const NORMALS_ID_SUFFIX = "-n";

export const BATCH_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * One batch line (without the reference blobs) for a source of size `src` ({width, height}), with or without a style
 * example. Returns {cfg, line}: `line` has the shape batch/index.mjs submitBatch takes (refs filled in by the caller).
 */
export function genBatchLine(depth, src, { id, style = false, typeKey = "", apply = "", caller = "", name = "", saveTo = null, payload = null, view = "" } = {}) {
  if (!BATCH_ID_RE.test(String(id ?? ""))) throw new Error(`Depth batch: bad item id "${id}".`);
  const cfg = genDepthConfig(depth, src);
  const line = {
    id: String(id), prompt: genPrompt(depth, { style: !!style, cfg, view }), width: cfg.width, height: cfg.height, quality: cfg.quality,
    transparent: false, ...(cfg.opaque ? { opaque: true } : {}), imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel, target: {},
    meta: {
      typeKey, name: name || String(id), description: "depth map", apply, caller, docType: "depth",
      ...(saveTo ? { saveTo: { dir: String(saveTo.dir ?? ""), name: String(saveTo.name ?? "") } } : {}),
      ...(payload ? { payload } : {})
    }
  };
  return { cfg, line };
}

/**
 * v7: the normals line of a depth line (NB3 with gen.normals; null otherwise, or when the depth line is not kept in
 * DEPTH_CANDIDATE_DIR: the pairing is by name). Same size, tier and thinking; its own prompt; refs filled in by the caller.
 */
export function genNormalsLine(depth, cfg, depthLine, { view = "" } = {}) {
  if (!perceptionOf(depth, cfg).normals) return null;
  const to = depthLine.meta?.saveTo;
  if (!to || to.dir !== DEPTH_CANDIDATE_DIR || !to.name) return null;
  const id = `${depthLine.id}${NORMALS_ID_SUFFIX}`;
  if (!BATCH_ID_RE.test(id)) throw new Error(`Depth batch: bad item id "${id}".`);
  return {
    ...depthLine, id, prompt: genNormalsPrompt(view), refs: undefined,
    // `kind` names the row in the batches window (batch/outcome.mjs describeItem): the same name as the depth's, another kind
    meta: { ...depthLine.meta, description: "normal map", saveTo: { dir: NORMALS_CANDIDATE_DIR, name: to.name },
      payload: { ...(depthLine.meta.payload ?? {}), ...(depthLine.meta.payload?.kind ? { kind: "normals" } : {}), normals: true } }
  };
}

/** Purposes of the references of one line, in request order (image 1 = source, image 2 = style example). */
export const genBatchPurposes = (style) => (style ? [GEN_REF_PURPOSE, GEN_STYLE_PURPOSE] : [GEN_REF_PURPOSE]);

const defaultDeps = async () => {
  const [run, refs, prov, batch, ext] = await Promise.all([
    import("./run.mjs"), import("../ref-convert.mjs"), import("../providers/index.mjs"), import("../batch/index.mjs"), import("../batch/external.mjs")
  ]);
  return {
    loadImage: (p, o) => run.loadImage(p, o),
    prepareRefs: (blobs, cfg, purposes) => refs.prepareRefs(blobs, cfg, purposes),
    supportsBatchFor: prov.supportsBatchFor,
    submitBatch: (o) => batch.submitBatch(o),
    hasHandler: (id) => !!ext.batchApplyHandler(id)
  };
};

/**
 * Submit depth maps as ONE batch.
 * @param {object} o
 * @param {object} o.depth   normalised cfg.depth (engine settings: gen.provider/model/quality/prompt/maxLong; gen.styleRef is
 *   the style example used when an item has no `style` of its own)
 * @param {string} o.apply   registered batch handler id (registerBatchApply)
 * @param {{id:string, path:string, style?:string, name?:string, saveTo?:{dir:string,name:string}, payload?:object}[]} o.items
 *   path = the source picture (Data path); style = the style-example depth map ("" = none)
 * @param {string} [o.typeKey] [o.caller]
 * @param {number} [o.maxSide]  read each source at most this long (2026-12-09, scene maps: the size the Now run reads, so the
 *   Gemini "auto" tier and the price are the same in both modes)
 * @param {object} [deps]  tests: {loadImage, prepareRefs, supportsBatchFor, submitBatch, hasHandler}
 * @returns {Promise<object>} the batch record ({id, status:"pending", estimatedCost, ...})
 *   Errors carry `code`: "noHandler", "noBatch" (model / provider without a Batch API), "styleRef", "source".
 */
export async function submitGenerativeDepthBatch({ depth, apply, items = [], typeKey = "", caller = "depth", maxSide = 0, view = "", normals = false, normalsOnly = false } = {}, deps = null) {
  const d = deps ?? (await defaultDeps());
  if (!apply || !d.hasHandler(apply)) throw Object.assign(new Error(`No batch handler "${apply}" is registered (registerBatchApply).`), { code: "noHandler" });
  if (!items.length) throw new Error("Depth batch: no items.");
  if (new Set(items.map((i) => i.id)).size !== items.length) throw new Error("Depth batch: item ids must be unique.");
  const styles = new Map();   // path -> loaded image (one Blob per path: the batch uploads it once)
  const prepared = new Map(); // style path -> prepared Blob (same identity for every line)
  const loadStyle = async (p) => {
    if (!styles.has(p)) {
      try { styles.set(p, await d.loadImage(p)); }
      catch (e) { throw Object.assign(new Error(`Style example ${p}: ${e?.message ?? e}`), { code: "styleRef", path: p }); }
    }
    return styles.get(p);
  };
  const out = [];
  let cfg0 = null;
  for (const it of items) {
    let stylePath = typeof it.style === "string" ? it.style.trim() : String(depth?.gen?.styleRef ?? "").trim();
    let src;
    try { src = await d.loadImage(it.path, maxSide > 0 ? { maxSide } : undefined); }
    catch (e) { throw Object.assign(new Error(`Source ${it.path}: ${e?.message ?? e}`), { code: "source", path: it.path }); }
    if (!(src?.w > 0 && src?.h > 0) || !src.blob) throw Object.assign(new Error(`Source ${it.path} could not be read.`), { code: "source", path: it.path });
    // v7: NB3's metric task takes no style example (a normals-only batch sends none either)
    if (normalsOnly || perceptionOf(depth, genDepthConfig(depth, { width: src.w, height: src.h })).metric) stylePath = "";
    const style = stylePath ? await loadStyle(stylePath) : null;
    const { cfg, line } = genBatchLine(depth, { width: src.w, height: src.h }, {
      id: it.id, style: !!style, typeKey, apply, caller, name: it.name, saveTo: it.saveTo, payload: it.payload, view
    });
    if (!cfg0) {
      if (!d.supportsBatchFor(cfg.provider, cfg.model)) {
        throw Object.assign(new Error(`${cfg.model} (${cfg.provider}) has no Batch API; choose a batch model (GPT Image 2.5) or run the maps now.`), { code: "noBatch" });
      }
      cfg0 = cfg;
    } else if (cfg.provider !== cfg0.provider || cfg.model !== cfg0.model) throw new Error("All depth maps of a batch must use one provider and model.");
    // source: its own conversion; style example: converted once per path (shared Blob -> one upload)
    const [srcRef] = (await d.prepareRefs([src.blob], cfg, [GEN_REF_PURPOSE])).blobs;
    let styleRef = null;
    if (style) {
      if (!prepared.has(stylePath)) prepared.set(stylePath, (await d.prepareRefs([style.blob], cfg, [GEN_STYLE_PURPOSE])).blobs[0]);
      styleRef = prepared.get(stylePath);
    }
    line.refs = styleRef ? [srcRef, styleRef] : [srcRef];
    if (style) line.meta.styleRef = stylePath;
    // the normals line goes first: when the results come in request order, the map's own line then finds its normals by name
    const nl = normals || normalsOnly ? genNormalsLine(depth, cfg, line, { view }) : null;
    if (nl) out.push({ ...nl, refs: [srcRef] });
    // 2026-12-14: only the normals (scene-map.mjs submitSceneNormalsBatch): the depth line is never sent
    if (!normalsOnly) out.push(line);
    else if (!nl) throw Object.assign(new Error(`${cfg.model} does not draw surface normals.`), { code: "normalsModel" });
  }
  return d.submitBatch({ provider: cfg0.provider, model: cfg0.model, items: out });
}
