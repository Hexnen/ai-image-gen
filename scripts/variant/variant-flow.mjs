// Map variants, the browser part (rules: variant-core.mjs). GM only. Nothing here copies the upscale: a variant IS an upscale
// job at 1× with its own target (upscale-flow.mjs: prepareUpscale, startJob, runTiles, submitUpscaleBatch, stitchJob):
//  - the target: the level's map (upscale targetFor), its own job flag (VARIANT_JOB_FLAG, so an upscale job of the same scene
//    is never replaced), the variant's image type (its Image tab: provider, model, quality, prompt, style references), and its
//    own request builder (variantRequest: the type's prompt + {type} by the scene's mode, one whole-picture request when the
//    picture fits one, the type's references);
//  - finishVariant: the tiles stitched with VARIANT_STITCH (no lock to the original's colours: the variant changes them; tiles
//    agree on the common shift instead), the file added to the level's record, the job dropped (its tile files emptied), and,
//    when the GM chose "show", the variant set as the level's map;
//  - switchVariant: any entry of the record (the original or a variant) becomes the level's map; the same framing, so the depth
//    map and Map Parallax's per-map values go with it (scene-map carryMapDepth) — never a new depth map;
//  - flatten (flatten-core "the chain"): the job remembers the flattened file its source holds (variant.flat, map-chain heldMark), the item keeps it,
//    and switchVariant refuses a picture whose baked tiles do not match the level's flattening (variant-core switchBlock).
import { MODULE_ID } from "../constants.mjs";
import { getConfig, fitConfig } from "../config-store.mjs";
import { normalizeUpscaleSettings, jobProgress } from "../upscale/upscale-core.mjs";
import { sceneModeOf } from "../scene/scene-mode.mjs";
import * as V from "./variant-core.mjs";
import { recordOf as flatRecordOf } from "../flatten/flatten-core.mjs";
import { staleSource, heldMark, readChain } from "../scene/map-chain.mjs";

const U = () => import("../upscale/upscale-flow.mjs");
const SM = () => import("../scene/scene-map.mjs");
const err = (code, message = code) => Object.assign(new Error(message), { code });
/** The localised reason of a switchBlock code. */
const blockText = (code) => game.i18n.localize(`AIIMG.Variant.Blocked.${code}`);

/**
 * The request of one variant tile (upscale-flow `t.request`): the variant type's provider / model / quality / size and
 * prompt, its references (style pictures), the scene's wording ({type}) and the context sentence of a variant. `over.aspect`
 * (a whole-picture job): the request reshaped to the picture's proportions, same pixel budget as the square.
 */
export function variantRequest(typeKey, over = {}, mode = "map", { requestConfig, base = getConfig(typeKey) } = {}) {
  const up = normalizeUpscaleSettings({ provider: base.provider, model: base.model, quality: base.quality, imageSize: base.imageSize, prompt: base.promptTemplate });
  const { cfg, R } = requestConfig(typeKey, up, { provider: over.provider, model: over.model, quality: over.quality, imageSize: over.imageSize }, base);
  let out = { ...cfg, refs: [...(base.refs ?? [])], promptType: V.typeWording(mode), contextPrompt: V.VARIANT_CONTEXT_PROMPT };
  if (over.aspect) out = fitConfig({ ...out, ...V.aspectSize(R, over.aspect) });
  return { cfg: out, R };
}

/** The variant target of a scene's level (`preset`; none = the running job's own, so it resumes with its own type). */
export async function variantTarget(scene, { levelId = "", preset = "" } = {}) {
  const Uf = await U();
  const job = Uf.readState({ doc: scene, flag: V.VARIANT_JOB_FLAG });
  const lid = levelId || job?.levelId || "";
  const p = V.VARIANT_PRESETS.includes(preset) ? preset : job?.variant?.preset || "night";
  const t = Uf.targetFor(scene, { levelId: lid });
  const mode = sceneModeOf(scene, t.levelId);
  return {
    ...t, flag: V.VARIANT_JOB_FLAG, typeKey: V.variantTypeKey(p), preset: p, mode,
    request: (typeKey, up, over) => variantRequest(typeKey, over, mode, { requestConfig: Uf.requestConfig })
  };
}

/** The level's record + what the level shows now. */
export async function variantsOf(scene, levelId = "") {
  const Uf = await U();
  const t = Uf.targetFor(scene, { levelId });
  const rec = V.recordOf(scene, t.levelId);
  const current = Uf.sourceOf(t);
  const flat = flatRecordOf(scene, t.levelId);
  // `blocked`: why an entry cannot be shown now (switchBlock code, "" = it can)
  const entries = V.entriesOf(rec).map((e) => ({ ...e, blocked: e.path === current ? "" : V.switchBlock(flat, rec, e.path) }));
  return { levelId: t.levelId, level: t.level, current, record: rec, flatten: flat, active: V.entryOf(rec, current), entries };
}

/** The running (or finished, not yet added) variant job of the scene, or null. */
export async function variantJob(scene) {
  const Uf = await U();
  return Uf.readState({ doc: scene, flag: V.VARIANT_JOB_FLAG });
}

/**
 * Plan + price of a variant (nothing sent). o: {preset, levelId, hint, split, context, apply, mode ("fast" | "batch")}.
 * @returns {Promise<object>} upscale prepareUpscale's result + {whole, preset, apply, estimate {tiles, perTile, total}}
 */
export async function prepareVariant(scene, o = {}) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can make a map variant.");
  if (!scene) throw err("noScene", "No scene.");
  const preset = V.VARIANT_PRESETS.includes(o.preset) ? o.preset : "night";
  const t = await variantTarget(scene, { levelId: o.levelId ?? "", preset });
  const Uf = await U();
  const rec = V.recordOf(scene, t.levelId);
  const current = Uf.sourceOf(t);
  if (!current) throw err("noMap", "This level has no map picture.");
  const flatRec = flatRecordOf(scene, t.levelId);
  const source = V.sourceFor(rec, current, flatRec);
  const dims = await Uf.rpc("load", { url: Uf.fileUrl(source) });
  const probe = t.request(t.typeKey, null, { aspect: dims.w / dims.h }).cfg;
  const whole = V.chooseWhole({ w: dims.w, h: dims.h, reqW: probe.width, reqH: probe.height, split: o.split });
  const apply = V.APPLY_MODES.includes(o.apply) ? o.apply : "show";
  const hint = String(o.hint ?? "").trim();
  const mode = o.mode === "batch" ? "batch" : "fast";
  const prep = await Uf.prepareUpscale(t, {
    opts: V.variantOpts({ hint, context: o.context !== false, whole }), mode, source, whole,
    // the flattened file the source holds: a flattened map, a variant of one, or an upscale of one (map-chain heldMark: 2026-12-08,
    // the history's random orders found a variant of an upscaled flattened map unmarked, shown next to its own tiles after Restore)
    extra: { kind: V.VARIANT_KIND, variant: { preset, hint, apply, mode: t.mode, flat: heldMark(source, await readChain(scene, t.levelId)) } }
  });
  const needs = V.needsHint(preset, prep.cfg.refs?.length ?? 0) && !hint;
  return { ...prep, target: t, whole, preset, apply, hint, needsHint: needs, estimate: Uf.estimateRun(prep, mode), record: rec };
}

/**
 * Start a new job from `prep` (an unfinished variant job of the scene is replaced; its tiles are emptied). `apply` ("show" |
 * "keep") overrides the prepared choice (the window changes it without preparing again).
 */
export async function startVariant(prep, { apply } = {}) {
  if (prep.needsHint) throw err("needsHint", "Describe the variant first.");
  if (!prep.plan.ok) throw err("plan", "This picture cannot be planned.");
  const Uf = await U();
  const a = V.APPLY_MODES.includes(apply) ? apply : prep.apply;
  return Uf.startJob({ ...prep, extra: { ...prep.extra, variant: { ...prep.extra?.variant, apply: a } } });
}

/**
 * Run the job's tiles Now (paid; upscale runTiles: limits, budget, call log with caller "variant"), then finish it when all
 * tiles are in. @returns {Promise<{state, stopped, cancelled, finished}>}  finished = finishVariant's result
 */
export async function runVariant(scene, { signal, onProgress, onStitch } = {}) {
  const st = await variantJob(scene);
  if (!st) throw err("noJob", "No variant job.");
  const t = await variantTarget(scene, { levelId: st.levelId, preset: st.variant?.preset });
  const Uf = await U();
  const r = await Uf.runTiles(t, { signal, onProgress });
  let finished = null;
  if (!r.cancelled && !r.stopped && jobProgress(r.state).complete) finished = await finishVariant(scene, { onProgress: onStitch });
  return { ...r, finished };
}

/** Send the job's tiles as one batch (half price, up to 24 h); the window finishes it when the results are in. */
export async function sendVariantBatch(scene) {
  const st = await variantJob(scene);
  if (!st) throw err("noJob", "No variant job.");
  const t = await variantTarget(scene, { levelId: st.levelId, preset: st.variant?.preset });
  return (await U()).submitUpscaleBatch(t);
}

/**
 * All tiles are in: stitch, record, drop the job; "show" = the variant becomes the level's map.
 * @returns {Promise<{path, item, record, shown, width, height, ms, fit}>}
 */
export async function finishVariant(scene, { onProgress } = {}) {
  const Uf = await U();
  const st = await variantJob(scene);
  if (!st) throw err("noJob", "No variant job.");
  if (!jobProgress(st).complete) throw err("notReady", "Not all tiles are in yet.");
  const preset = st.variant?.preset ?? "custom";
  const t = await variantTarget(scene, { levelId: st.levelId, preset });
  const r = await Uf.stitchJob(t, { onProgress, opts: { lock: false, stitch: V.VARIANT_STITCH }, name: V.variantName(st.src, preset) });
  const prev = V.recordOf(scene, t.levelId), flatRec = flatRecordOf(scene, t.levelId);
  // 2026-12-08: the map changed while the job ran (flatten, sketch, upscale Use / Restore, a picture set by hand): the variant is a
  // look of the older picture, so it goes in the list but is not shown (it would replace that change; map-chain staleSource)
  const stale = staleSource(st.src, V.sourceFor(prev, Uf.sourceOf(t), flatRec));
  // the flattened file the source held when the job was prepared (a job from before the marks: what it holds now)
  const flat = typeof st.variant?.flat === "string" ? st.variant.flat : V.flatMarkOf(flatRec, prev, st.src);
  const item = { id: foundry.utils.randomID(8), preset, label: V.hintExcerpt(st.variant?.hint), path: r.path, from: st.src, at: Date.now(), cost: Math.round((Number(st.spent) || 0) * 1e4) / 1e4, hint: String(st.variant?.hint ?? "").slice(0, 300), flat };
  const record = V.withVariant(prev, item);
  await scene.update({ [`flags.${MODULE_ID}.${V.VARIANTS_FLAG}.${t.levelId}`]: record });
  // the job is done (its result is in the record): its state goes, its tile files are emptied (upscale discardJob)
  await Uf.discardJob(t).catch((e) => console.warn(`${MODULE_ID} | variant: dropping the finished job`, e));
  let shown = false;
  // a flattening done or restored while the job ran: the variant is kept in the list, not shown (`blocked` says why)
  const blocked = st.variant?.apply !== "keep" ? V.switchBlock(flatRecordOf(scene, t.levelId), record, r.path) || stale : "";
  if (st.variant?.apply !== "keep" && !blocked) { await switchVariant(scene, { levelId: t.levelId, path: r.path }); shown = true; }
  return { path: r.path, item, record, shown, blocked, width: r.width, height: r.height, ms: r.ms, fit: r.fit, shifts: r.shifts, locks: r.locks };
}

/**
 * Set an entry of the level's record as its map (`path`, or `id`: "base" = the original). The old picture's depth and Map
 * Parallax's per-map values go to the new one first (same framing). @returns {Promise<boolean>} changed
 */
export async function switchVariant(scene, { levelId = "", path = "", id = "" } = {}) {
  if (!game.user?.isGM) throw err("gm", "Only a GM can switch the map.");
  const Uf = await U();
  const t = Uf.targetFor(scene, { levelId });
  const rec = V.recordOf(scene, t.levelId);
  const to = path || (id === "base" ? rec?.base : rec?.items?.find((i) => i.id === id)?.path) || "";
  if (!to || !V.entryOf(rec, to)) throw err("notInList", "This picture is not one of the level's variants.");
  const from = Uf.sourceOf(t);
  if (from === to) return false;
  const blocked = V.switchBlock(flatRecordOf(scene, t.levelId), rec, to);
  if (blocked) throw err(blocked, blockText(blocked));
  if (from) await (await SM()).carryMapDepth({ scene, levelId: t.levelId, from, to, kind: "variant" });
  await Uf.setSource(t, to);
  return true;
}

/** Take a variant off the level's list (its file stays). The variant on show cannot be removed: switch away first. */
export async function removeVariant(scene, { levelId = "", id } = {}) {
  const Uf = await U();
  const t = Uf.targetFor(scene, { levelId });
  const rec = V.recordOf(scene, t.levelId);
  const item = rec?.items?.find((i) => i.id === id);
  if (!item) return false;
  if (item.path === Uf.sourceOf(t)) throw err("onShow", "This variant is the level's map now.");
  const next = V.withoutVariant(rec, id);
  await scene.update({ [`flags.${MODULE_ID}.${V.VARIANTS_FLAG}.${t.levelId}`]: next });
  return true;
}

/** Drop the scene's unfinished variant job (its tiles are emptied; nothing in the list changes). */
export async function discardVariantJob(scene) {
  const st = await variantJob(scene);
  if (!st) return null;
  const t = await variantTarget(scene, { levelId: st.levelId, preset: st.variant?.preset });
  return (await U()).discardJob(t);
}
