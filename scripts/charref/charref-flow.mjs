// "Karta postaci" (2026-11-29): the Foundry side of character reference sheets. One run = one image (Teraz, no Batch):
// the character's images (portrait, token, outside images) + the type's template sheet + the type's style references
// + the main prompt from the type's settings. The result is saved under ai-image-gen/_charref/<system>/<actor>/ and
// kept in the actor's flag (versions); the generate dialog can then send it as the subject reference.
// Pure rules: charref-core.mjs. Decisions (provisional): dev/charref-notes.md.
import { MODULE_ID, DATA_ROOT, CHARREF_APPLY_ID } from "../constants.mjs";
import { settleHeld, releaseHeld } from "../batch/now-hold.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig, fitConfig, renderPrompt } from "../config-store.mjs";
import { getKey } from "../settings.mjs";
import { executeGeneration, estimateInfo, assertCanApply, loadRefs, maxRefsFor } from "../generate-flow.mjs";
import { purposeOverride } from "../ref-convert.mjs";
import { sheetWanted } from "../dialog-prefs.mjs";
import { saveImageBlobEx, slug, sniffMime, dropUsedRaw } from "../save-image.mjs";
import { outputOptsFromConfig, statsPatch } from "../optimize.mjs";
import { updateCall } from "../call-log.mjs";
import { currentImageProblem } from "../current-ref.mjs";
import {
  CHARREF_FLAG, normalizeState, sheetSize, planImages, roleCounts, charRefPrompt, runBlocker, addVersion, charRefDir,
  MAX_EXTERNAL
} from "./charref-core.mjs";
import { routeUrl } from "../route.mjs";

/** The actor's character-reference state (flag, normalised). */
export const charRefState = (actor) => normalizeState(actor?.getFlag?.(MODULE_ID, CHARREF_FLAG) ?? actor?.flags?.[MODULE_ID]?.[CHARREF_FLAG]);

/** Write the whole state (GM). */
export async function saveCharRefState(actor, state) {
  await actor.update({ [`flags.${MODULE_ID}.${CHARREF_FLAG}`]: normalizeState(state) });
  return charRefState(actor);
}

/**
 * The sheet the generate dialog may send as the subject reference: the one in use, when the actor has one and
 * "use in generation" is on. "" = none.
 */
export function sheetFor(doc) {
  if (doc?.documentName !== "Actor") return "";
  const s = charRefState(doc);
  return s.use && s.path ? s.path : "";
}

/** The sheet a run of image type `typeKey` sends: the one in use, unless the GM switched it off for that type. */
export const sheetForRun = (doc, typeKey) => (sheetWanted(typeKey) ? sheetFor(doc) : "");

/** The sheet's file as the run's reference; a sheet that cannot be read stops the run before anything is sent. */
export async function loadSheet(path, signal) {
  try { return (await loadRefs([path], signal))[0]; }
  catch (e) {
    if (e?.name === "AbortError") throw e;
    throw Object.assign(new Error(game.i18n.format("AIIMG.Gen.Sheet.LoadFailed", { error: e?.message ?? String(e) })), { code: "sheet-ref" });
  }
}

/** The type key of the actor's sheets (its portrait type). */
export const charRefTypeKey = (actor) => resolveTypeKey(actor);

/**
 * The config of a sheet run: the type's model and quality, the sheet's aspect, never a transparent background,
 * the main prompt as the template; `refs` = the type's style references when the tab says so (sent after the template).
 */
export function sheetConfig(typeKey) {
  const base = getConfig(typeKey);
  const cr = base.charRef;
  return { cfg: fitConfig({ ...base, ...sheetSize(cr.aspect), transparent: false, promptTemplate: cr.prompt, refs: cr.styleRefs ? [...base.refs] : [] }), charRef: cr };
}

const defaultsOf = (actor) => [globalThis.CONST?.DEFAULT_TOKEN, actor?.constructor?.DEFAULT_ICON].filter(Boolean);

/** Portrait / token of the actor: the path and why it cannot go ("" = it can). */
export function ownImages(actor) {
  const defaults = defaultsOf(actor);
  const portrait = String(actor?.img ?? "");
  const token = String(actor?.prototypeToken?.texture?.src ?? "");
  return {
    portrait: { src: portrait, problem: currentImageProblem(portrait, { defaults }) },
    token: { src: token, problem: currentImageProblem(token, { defaults }) }
  };
}

/**
 * Everything one run would send, without sending: images in order with roles, the exact prompt, the config, the cost
 * estimate and why it cannot run ("" = it can). The window shows this; runCharRef sends exactly this.
 */
export function describeRun(actor, state = charRefState(actor)) {
  const key = charRefTypeKey(actor);
  const { cfg, charRef } = sheetConfig(key);
  const own = ownImages(actor);
  const plan = planImages({
    portrait: state.usePortrait && !own.portrait.problem ? own.portrait.src : "",
    token: state.useToken && !own.token.problem ? own.token.src : "",
    inputs: state.inputs,
    template: charRef.template,
    styleRefs: cfg.refs
  });
  const counts = roleCounts(plan);
  const filled = renderPrompt(charRef.prompt, { description: state.notes.trim(), name: actor?.name ?? "", type: actor?.type ?? "" });
  const prompt = charRefPrompt(filled, counts);
  const max = maxRefsFor(cfg.provider, cfg.model);
  const est = estimateInfo(cfg, plan.length, "sync");
  const blocker = runBlocker({ prompt: filled, subjects: counts.subjects, notes: state.notes, total: plan.length, max, hasKey: !!getKey(cfg.provider) });
  return { key, cfg, charRef, plan, counts, prompt, max, est, blocker, own };
}

/**
 * Generate one sheet. Images: [character..., template, style...] (the first character image as the run's subject,
 * so OpenAI gets an opaque background). Saved at the model's full size (no resize), added as the version in use.
 * @returns {Promise<{path:string, cost:number, prompt:string}>}
 */
export async function runCharRef(actor, { signal } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can build character sheets.");
  assertCanApply(actor);
  const state = charRefState(actor);
  const d = describeRun(actor, state);
  if (d.blocker) throw Object.assign(new Error(game.i18n?.localize?.(`AIIMG.CharRef.Block.${d.blocker}`) ?? d.blocker), { code: `charref-${d.blocker}` });
  // the type's style references: their own per-image purpose; everything is loaded here so the order is ours
  const blobs = await loadRefs(d.plan.map((x) => x.path), signal);
  const purposes = d.plan.map((x) => (x.role === "style" ? purposeOverride(getConfig(d.key), x.path) : x.purpose));
  const lead = d.plan[0]?.role === "subject";
  const cfg = { ...d.cfg, refs: [] };
  const meta = {
    system: game.system.id, docType: "Actor-charref", name: `${actor.name ?? "character"} sheet`, typeKey: d.key,
    description: d.charRef.prompt.slice(0, 200), charRef: true
  };
  const dir = charRefDir(DATA_ROOT, game.system.id, actor, slug);
  const res = await executeGeneration({
    // "Use" in Pracownia, when the page went away before the sheet was saved (applyCharRefPick)
    resume: { apply: CHARREF_APPLY_ID, payload: { actorUuid: actor.uuid, model: d.cfg.model }, saveTo: { dir, name: `${slug(actor.name, "character")}-sheet-raw` } },
    doc: actor, description: state.notes, key: d.key, cfg, prompt: d.prompt, meta, count: 1,
    subjectRef: lead ? blobs[0] : null,
    extraRefs: lead ? blobs.slice(1) : blobs,
    extraRefPurposes: lead ? purposes.slice(1) : purposes,
    signal, runKind: "fast"
  });
  const cand = res.candidates[0];
  try {
    const path = await keepSheet(actor, cand.blob, { cfg, cost: cand.cost, model: d.cfg.model, logId: cand.logId });
    await settleHeld([cand]);
    return { path, cost: cand.cost, prompt: d.prompt };
  } catch (e) { await releaseHeld([cand]); throw e; }
}

/** Save a generated sheet and make it the actor's version in use. -> path */
async function keepSheet(actor, blob, { cfg, cost, model, logId }) {
  const dir = charRefDir(DATA_ROOT, game.system.id, actor, slug);
  const { path, stats } = await saveImageBlobEx(blob, { dir, name: `${slug(actor.name, "character")}-sheet`, optimize: { ...outputOptsFromConfig(cfg), maxEdge: 0, alpha: false } });
  if (logId) await updateCall(logId, { ...statsPatch(stats), resultPath: path }).catch(() => {});
  await saveCharRefState(actor, addVersion(charRefState(actor), { path, at: Date.now(), cost, model }));
  return path;
}

/** The GM accepted, in Pracownia, a sheet that waited on disk (registerBatchApply CHARREF_APPLY_ID). */
export async function applyCharRefPick({ path, payload, cost } = {}) {
  const actor = await fromUuid(payload?.actorUuid);
  if (!actor) throw Object.assign(new Error(`Document not found: ${payload?.actorUuid}`), { permanent: true });
  const res = await fetch(routeUrl(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const made = await keepSheet(actor, await res.blob(), { cfg: sheetConfig(charRefTypeKey(actor)).cfg, cost, model: payload.model });
  await dropUsedRaw(path);   // "Keep the raw model file" off
  return { path: made };
}

const IMG_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

/**
 * Keep an outside image (dropped / pasted / chosen file) with the actor: its original bytes under <dir>/inputs.
 * Only PNG, JPEG, WebP (by content), at most 20 MB. @returns {Promise<string>} the stored path
 */
export async function uploadInput(actor, file) {
  if (!file) throw new Error("No file");
  if (file.size > 20 * 1024 * 1024) throw new Error(`${file.name ?? "file"}: larger than 20 MB`);
  const type = sniffMime(await file.slice(0, 16).arrayBuffer());
  if (!IMG_EXT[type]) throw new Error(`${file.name ?? "file"}: not a PNG, JPEG or WebP image`);
  const dir = `${charRefDir(DATA_ROOT, game.system.id, actor, slug)}/inputs`;
  const base = String(file.name ?? "").replace(/\.[^.]+$/, "") || "input";
  const r = await saveImageBlobEx(new Blob([file], { type }), { dir, name: base, passthrough: true });
  return r.path;
}

export { MAX_EXTERNAL };
