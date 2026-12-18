// 2026-12-14 (owner): a scene's splash pictures, the Foundry side (rules: splash-core.mjs; the list: scene/scene-tile.mjs).
// Every client: the answer to Sketch Reveal's "what plays on entry" hook. GM: the "new splash" window (style, words, the scene's
// map as the model's guide, Now / Batch), saving (with the pencil sketch the reveal starts from), choose / preview / remove.
// A Now picture is on disk before the pick window opens (generateImage + resume): after a reload "Use" adds it (SPLASH_APPLY_ID).
import { MODULE_ID, SPLASH_APPLY_ID } from "../constants.mjs";
import * as S from "./splash-core.mjs";
import { mapLevelOf } from "../scene/scene-mode.mjs";
import { hasPicture } from "../scene/theatre.mjs";
import { sceneShapes, fitShape, sceneSizeArgs, SCENE_DESCRIPTION_FLAG, SCENE_TYPE_MODEL } from "../scene/scene-gen-plan.mjs";
import { registerImageType } from "../image-types.mjs";
import { registerBatchApply } from "../batch/external.mjs";
import { listBatches, TERMINAL } from "../batch/record.mjs";
import { holdsRetry } from "../batch/outcome.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { saveImageBlobEx, slugWith, typeDirFor, dropUsedRaw, isTombBlob, keepRawFiles } from "../save-image.mjs";
import { batchOffKey } from "../model-choice.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { routeUrl } from "../route.mjs";

/** Tests / live checks, never a paid call: replace api.generateImage / api.submitImageBatch / the sketch maker. */
export const splashTestHooks = { generate: null, submit: null, sketch: null };
const SKETCH_EDGE = 2048;

const newId = () => foundry.utils.randomID(16);
const dir = () => typeDirFor(S.SPLASH_TYPE_KEY, MODULE_ID);
const defaultStyle = () => { try { return S.splashStyle(game.settings.get(MODULE_ID, S.SPLASH_STYLE_SETTING))?.id ?? S.SPLASH_STYLE_DEFAULT; } catch { return S.SPLASH_STYLE_DEFAULT; } };
const fail = (e) => { console.error(`${MODULE_ID} | splash`, e); ui.notifications.error(F("AIIMG.Splash.Failed", { error: esc(e?.message ?? e) })); return null; };

/** init, every client: Sketch Reveal asks what plays on entry into a scene without its own setting. */
export function registerSplashEntry() {
  Hooks.on("sketchReveal.resolveScene", (scene, out) => { out.reveal ??= S.entryReveal(scene); });
  // "show to all": every client finds the picture itself, from the reference the GM's page sent
  Hooks.on("sketchReveal.resolveSplash", (ref, out) => {
    const scene = game.scenes.get(ref?.sceneId), reveal = scene && revealOf(scene, ref.splashId);
    if (reveal) out.reveal ??= reveal;
  });
}

/** ready (GM): the image type (model, prompt, size: the types window) and the handler of batch / recovered pictures. */
export function registerSplashJobs() {
  if (!game.user?.isGM) return;
  try {
    registerImageType({
      key: S.SPLASH_TYPE_KEY, label: "AIIMG.Splash.TypeLabel", group: "AIIMG.Splash.Group", owner: MODULE_ID, hideTabs: ["upscale", "depth"],
      defaults: { ...SCENE_TYPE_MODEL, promptTemplate: S.SPLASH_PROMPT, width: 2048, height: 1152, quality: "high",
        refPurpose: "max", refMaxEdge: 512, output: { maxEdge: 4096, format: "webp", quality: 0.92 } }
    });
    registerBatchApply(SPLASH_APPLY_ID, (a) => applySplashBatchItem(a), {
      describe: (item) => ({ name: item?.meta?.name ?? "?", kind: L("AIIMG.Splash.Kind") }),
      open: ({ item }) => openSplashScene(item?.meta?.payload),
      openLabel: L("AIIMG.SceneMap.GenOpen")
    });
  } catch (e) { console.error(`${MODULE_ID} | splash type`, e); }
}

/* ---------- the record ---------- */

const write = (scene, record) => scene.update({ [`flags.${MODULE_ID}.${S.SPLASH_FLAG}`]: record });

/** A picture's pencil sketch, saved beside it ("" when it could not be made: the reveal then starts on blank paper). */
async function makeSketch(path, name) {
  try {
    if (splashTestHooks.sketch) return await splashTestHooks.sketch(path, name);
    const res = await fetch(routeUrl(path));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const bmp = await createImageBitmap(await res.blob());
    const k = Math.min(1, SKETCH_EDGE / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
    const canvas = new OffscreenCanvas(w, h), ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const pixels = ctx.getImageData(0, 0, w, h);
    pixels.data.set(S.pencilSketch(pixels.data, w, h));
    ctx.putImageData(pixels, 0, 0);
    return (await saveImageBlobEx(canvas, { dir: dir(), name: slugWith(name, "-sketch", "splash") })).path;
  } catch (e) { console.warn(`${MODULE_ID} | splash sketch`, e); return ""; }
}

/** Add a saved picture to the scene's list (`job`: a result handled twice is added once). -> the item, or null (there). */
export async function addSplash(scene, { path, style = "", job = "" }) {
  const id = job || newId();
  const has = () => S.splashRecord(scene).items.some((i) => i.id === id || i.path === path);
  if (has()) return null;
  const item = { id, path, sketch: await makeSketch(path, scene.name), style, created: Date.now() };
  const next = S.withSplash(S.splashRecord(scene), item);   // read again: the sketch took a while
  if (!next) return null;
  await write(scene, next);
  ui.notifications.info(F("AIIMG.Splash.Added", { name: esc(scene.name) }));
  return item;
}

export const chooseSplash = (scene, id) => write(scene, S.toggledSplash(S.splashRecord(scene), id));

/** Off the list after a yes; the file stays. */
export async function removeSplash(scene, id) {
  const ok = await foundry.applications.api.DialogV2.confirm({
    window: { title: L("AIIMG.Splash.Remove"), icon: "fa-solid fa-trash" }, content: `<p>${esc(L("AIIMG.Splash.RemoveHint"))}</p>`, rejectClose: false
  });
  if (ok) await write(scene, S.withoutSplash(S.splashRecord(scene), id));
}

export function previewSplash(scene, id) {
  const item = S.splashRecord(scene).items.find((i) => i.id === id);
  if (item) new foundry.applications.apps.ImagePopout({ src: item.path, window: { title: F("AIIMG.Splash.TitleOf", { name: scene.name }) } }).render({ force: true });
}

/** Sketch Reveal can open its editor on a picture's settings (api.editConfig, 0.2.16). */
export const canEditSplash = () => !!game.modules.get("sketch-reveal")?.active && !!game.modules.get("sketch-reveal").api?.editConfig;

/** Sketch Reveal's editor (effect, its options, pencil pass, paper, camera, title, ending) on one picture of the list. */
export async function editSplash(scene, id) {
  if (!game.user?.isGM) return null;
  const item = S.splashRecord(scene).items.find((i) => i.id === id);
  if (!item) return null;
  if (!canEditSplash()) { ui.notifications.warn(L("AIIMG.Splash.Entry.old")); return null; }
  return game.modules.get("sketch-reveal").api.editConfig({
    title: F("AIIMG.Splash.EditTitle", { name: scene.name }), note: L("AIIMG.Splash.EditNote"), name: scene.name, scene,
    config: S.splashConfig(item), sketch: item.sketch || S.BLANK_SKETCH, painted: item.path,
    onSave: async (config) => {
      const next = S.withSplashConfig(S.splashRecord(scene), id, config);   // read again: the window was open a while
      if (!next) return ui.notifications.warn(L("AIIMG.Splash.Gone"));
      await write(scene, next);
    }
  });
}

/** Sketch Reveal can play a picture of ours, here or for everyone (api.playSplash / showRefToAll, 0.2.16). */
export const canPlaySplash = () => !!game.modules.get("sketch-reveal")?.active && !!game.modules.get("sketch-reveal").api?.showRefToAll;

function revealOf(scene, id) {
  const reveal = S.itemReveal(scene, S.splashRecord(scene).items.find((i) => i.id === id));
  return reveal && { ...reveal, scene };
}

/** The reveal as it will look, on the GM's screen alone. */
export function testSplash(scene, id) {
  if (!game.user?.isGM) return null;
  if (!canPlaySplash()) { ui.notifications.warn(L("AIIMG.Splash.Entry.old")); return null; }
  return game.modules.get("sketch-reveal").api.playSplash(revealOf(scene, id));
}

/** The reveal on every screen, started together; the scene's choice for entry stays as it was. */
export function showSplash(scene, id) {
  if (!game.user?.isGM) return null;
  if (!canPlaySplash()) { ui.notifications.warn(L("AIIMG.Splash.Entry.old")); return null; }
  return game.modules.get("sketch-reveal").api.showRefToAll({ sceneId: scene.id, splashId: id });
}

/* ---------- generation ---------- */

/** Price and call arguments of one run (no call). `o` = the window's answers. */
export function estimateSplash(scene, o = {}) {
  const typeKey = S.SPLASH_TYPE_KEY;
  const cfg = getConfig(typeKey);
  const sizeArgs = sceneSizeArgs(o.provider ?? cfg.provider, { mode: "totm", shape: o.shape || S.SPLASH_SHAPE, ...(o.tier ? { tier: o.tier } : {}) });
  const description = S.splashDescription(o.description, o.style, scene.name);
  const template = S.splashTemplate(cfg.promptTemplate, o.reference);
  const prompt = { description, ...(template ? { promptTemplate: template } : {}) };
  const model = { ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), ...(o.thinkingLevel ? { thinkingLevel: o.thinkingLevel } : {}) };
  const e = game.modules.get(MODULE_ID).api.estimateGeneration({ typeKey, count: 1, mode: o.run === "batch" ? "batch" : "sync", ...(o.reference ? { refsCount: 1 } : {}), ...sizeArgs, ...model, ...prompt });
  return { ...e, typeKey, sizeArgs, prompt, modelArgs: model };
}

/** What the "new splash" window starts from: the default style, the scene's saved description, 16:9, the map if it has one. */
export function splashDefaults(scene) {
  return { style: defaultStyle(), description: String(scene.flags?.[MODULE_ID]?.[SCENE_DESCRIPTION_FLAG] ?? ""), shape: S.SPLASH_SHAPE, reference: hasPicture(scene) };
}

/** The "new splash" window. -> the answers or null. */
async function ask(scene) {
  const { DialogV2 } = foundry.applications.api;
  const [{ runChoiceRows, runIn, wireRunChoice }, { shapeOptionsHtml, priceLine }, { hintTip }] = await Promise.all([
    import("../run-choice-ui.mjs"), import("../scene/scene-gen.mjs"), import("../ui-kit/util.mjs")]);
  const start = splashDefaults(scene);
  const { style: style0, description: words0, reference: map } = start;
  const optsIn = (f) => {
    if (!f) return start;
    const r = runIn(f);
    return { style: f.style.value, description: f.description.value.trim(), shape: f.shape.value, reference: map && f.reference.checked,
      ...(r.provider ? { provider: r.provider } : {}), ...(r.model ? { model: r.model } : {}), ...(r.thinkingLevel ? { thinkingLevel: r.thinkingLevel } : {}), run: r.mode };
  };
  const est = (o) => { try { return estimateSplash(scene, o); } catch (e) { console.warn(`${MODULE_ID} | splash estimate`, e); return null; } };
  const e0 = est(optsIn(null));
  const type = getConfig(S.SPLASH_TYPE_KEY);
  const choice0 = { provider: e0?.provider ?? type.provider, model: e0?.model ?? type.model };
  const shapes0 = sceneShapes(choice0.provider, choice0.model);
  const keyWarn = (e) => (e && !e.hasKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(e.providerLabel) }) : "");
  const content = `
    <div class="aiimg-pair"><div class="form-group"><label>${esc(L("AIIMG.Sketch.Style"))}</label><div class="form-fields"><select name="style">${S.SPLASH_STYLES.map((s) => `<option value="${s.id}"${s.id === style0 ? " selected" : ""}>${esc(L(S.styleNameKey(s.id)))}</option>`).join("")}</select></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenShape"))}</label><div class="form-fields"><select name="shape">${shapeOptionsHtml(shapes0, fitShape(S.SPLASH_SHAPE, shapes0))}</select></div></div></div>
    <div class="form-group stacked"><label>${esc(L("AIIMG.SceneMap.GenDescription"))}</label><textarea name="description" rows="3" placeholder="${esc(L("AIIMG.Splash.DescriptionHint"))}">${esc(words0)}</textarea></div>
    <div class="form-group"><label>${esc(L("AIIMG.Splash.MapReference"))}</label><div class="form-fields">${hintTip(L(map ? "AIIMG.Splash.MapReferenceHint" : "AIIMG.Splash.NoMap"))}<input type="checkbox" name="reference"${map ? " checked" : " disabled"}></div></div>
    ${runChoiceRows({ cls: "aiimg-splash", choice: choice0, thinking: e0?.thinkingLevel || type.thinkingLevel })}
    <p class="hint aiimg-splash-price">${priceLine(e0)}</p>
    <p class="hint aiimg-splash-nokey">${keyWarn(e0)}</p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> ${F("AIIMG.SceneMap.Settings", { type: esc(L("AIIMG.Splash.TypeLabel")) })}</a></p>`;
  return DialogV2.prompt({
    window: { title: F("AIIMG.Splash.NewTitle", { name: scene.name }), icon: "fa-solid fa-image" }, classes: ["aiimg-compact"], position: { width: 500 }, content, rejectClose: false,
    ok: { label: L("AIIMG.SceneMap.GenRun"), icon: "fa-solid fa-wand-magic-sparkles", callback: (ev, b) => optsIn(b.form.elements) },
    render: (ev, dlg) => {
      const el = dlg.element;
      const f = (el.matches?.("form") ? el : el.querySelector("form")).elements;
      const runBtn = el.querySelector('button[data-action="ok"]');
      const run = wireRunChoice({ el, f, cls: "aiimg-splash", typeThink: () => getConfig(S.SPLASH_TYPE_KEY).thinkingLevel,
        estimate: (pick, mode) => est({ ...optsIn(f), ...pick, run: mode }) });
      const refresh = () => {
        const { cur } = run.refresh();
        el.querySelector(".aiimg-splash-price").innerHTML = priceLine(cur);
        el.querySelector(".aiimg-splash-nokey").innerHTML = keyWarn(cur);
        if (runBtn) runBtn.disabled = !cur;
      };
      refresh();
      f.description.addEventListener("input", refresh);
      for (const k of ["style", "shape", "reference", "thinking"]) f[k]?.addEventListener("change", refresh);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", refresh));
      f.model?.addEventListener("change", () => {
        run.setThinking();
        const r = runIn(f), list = sceneShapes(r.provider, r.model), keep = fitShape(f.shape.value, list);
        f.shape.innerHTML = shapeOptionsHtml(list, keep);
        f.shape.value = keep;
        refresh();
      });
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: S.SPLASH_TYPE_KEY })));
    }
  }).catch(() => null);
}

/** "+ Nowy splash" of a tile's list: ask, then run. */
export async function newSplash(scene) {
  if (!game.user?.isGM || !scene) return null;
  const a = await ask(scene);
  return a ? runSplash(scene, a) : null;
}

/**
 * One run from the window's answers. Now: the picker, then the scene's list. Batch: added when the result arrives.
 * `pick: false` (api.splash): no picker, the one picture goes straight to the list. `onError`: told why nothing was added.
 */
export async function runSplash(scene, a, { pick = true, onError = null } = {}) {
  if (!game.user?.isGM || !scene) return null;
  const failed = (err) => { onError?.(err); return fail(err); };
  const refuse = (text) => { onError?.(new Error(text)); ui.notifications.warn(text); return null; };
  const api = game.modules.get(MODULE_ID)?.api;
  const reference = a.reference && hasPicture(scene) ? mapLevelOf(scene).background.src : "";
  const refs = reference ? { refs: [reference] } : {};
  const batch = a.run === "batch";
  let e;
  try { e = estimateSplash(scene, { ...a, reference: !!reference }); }
  catch (err) { return failed(err); }
  if (!e.hasKey && !splashTestHooks.generate && !splashTestHooks.submit) return refuse(F("AIIMG.SceneMap.GenNoKey", { provider: e.providerLabel }));
  if (batch && !e.canBatch) return refuse(F(batchOffKey(e.noBatchReason, "list"), { model: esc(e.modelLabel), provider: esc(e.providerLabel) }));
  const { description, promptTemplate } = e.prompt;
  const tpl = promptTemplate ? { promptTemplate } : {};
  const { imageSize, ...size } = e.sizeArgs;
  const style = S.splashStyle(a.style)?.id ?? "";
  const jobId = newId();
  // the record players can read names the scene and the style only, never the GM's words
  const payload = { jobId, sceneUuid: scene.uuid, styleId: style };
  const saveTo = { dir: dir(), name: `${slugWith(scene.name, "-splash", "splash")}-${jobId}` };
  const common = { typeKey: e.typeKey, caller: MODULE_ID, ...e.modelArgs, ...(imageSize ? { imageSize } : {}), ...tpl };
  if (batch) {
    try {
      const submit = splashTestHooks.submit ?? api.submitImageBatch;
      const record = await submit({ ...common, apply: SPLASH_APPLY_ID, items: [{ id: `${jobId}-0`, description, name: scene.name, ...size, ...refs, saveTo: { ...saveTo, name: `${slugWith(scene.name, "-raw", "splash")}-${jobId}` }, payload }] });
      ui.notifications.info(F("AIIMG.Splash.BatchSent", { name: esc(scene.name) }));
      return { mode: "batch", batch: record };
    } catch (err) { return failed(err); }
  }
  let res;
  try {
    const generate = splashTestHooks.generate ?? api.generateImage;
    res = await generate({ ...common, description, name: scene.name, count: 1, pick, ...size, ...refs, saveTo,
      title: F("AIIMG.Splash.NewTitle", { name: scene.name }), resume: { apply: SPLASH_APPLY_ID, payload, saveTo } });
  } catch (err) {
    if (err?.cancelled) { onError?.(err); return null; }
    return failed(err);
  }
  if (!res?.path) { onError?.(new Error("No picture came back.")); return null; }
  try {
    const item = await addSplash(scene, { path: res.path, style, job: jobId });
    await res.settle?.();
    return item;
  } catch (err) {
    await res.release?.();   // the picture waits in Pracownia: accepting it adds it
    return failed(err);
  }
}

/* ---------- api.splash (macros, other modules; GM) ---------- */

/** The window's starting answers with the caller's over them (`tier` = Gemini size "1K"/"2K"/"4K"; without it: automatic). */
const answers = (scene, o = {}) => {
  const d = { ...splashDefaults(scene), run: "now", ...o };
  return { ...d, reference: d.reference && hasPicture(scene) };
};

/**
 * The scene's splash pictures sent in a Batch and not on its list yet: "waiting" (at the provider) or "unsaved" (paid, its save
 * failed: "retry" in the batches window). A caller that would pay again looks here first.
 */
function pendingSplash(scene) {
  const listed = new Set(S.splashRecord(scene).items.map((i) => i.id));
  return listBatches().flatMap((rec) => {
    const done = TERMINAL.includes(rec.status);
    if (done && !holdsRetry(rec)) return [];
    return (rec.items ?? []).filter((i) => i.meta?.apply === SPLASH_APPLY_ID && i.meta.payload?.sceneUuid === scene.uuid && !listed.has(i.meta.payload.jobId))
      .map((i) => ({ batch: rec.id, job: i.meta.payload.jobId, style: i.meta.payload.styleId ?? "", status: done ? "unsaved" : "waiting", created: rec.createdAt }));
  });
}

export const splashApi = Object.freeze({
  version: 1,
  styles: () => S.SPLASH_STYLES.map((s) => ({ id: s.id, name: L(S.styleNameKey(s.id)) })),
  /** Can the scene's map go along as the model's guide? */
  hasMap: (scene) => hasPicture(scene),
  list: (scene) => S.splashRecord(scene).items,
  pending: pendingSplash,
  /** Price and settings of one run, nothing sent: api.estimateGeneration's fields. */
  estimate: (scene, o) => estimateSplash(scene, answers(scene, o)),
  /**
   * PAID: one splash picture for the scene, no window: the "new splash" window's own run (runSplash). Asks nothing, so the
   * caller confirms first (and looks at list / pending). -> {item, error}: `run: "now"` (default) = the added list entry;
   * `run: "batch"` = the batch record (the picture is added later, by whichever GM page collects it). Or why there is none.
   */
  async generate(scene, o) {
    let error = null;
    const item = await runSplash(scene, answers(scene, o), { pick: false, onError: (e) => { error = e; } });
    return { item: item?.mode === "batch" ? item.batch : item, error };
  }
});

/* ---------- batch and recovered pictures ---------- */

const applying = new Map();   // job id -> the apply running on this page

/** A batch result (or a Now picture accepted after a reload): saved in the type's format and added to the scene's list. */
export function applySplashBatchItem(args = {}) {
  const job = String(args?.payload?.jobId ?? "");
  if (applying.has(job)) return applying.get(job);
  const p = applyJob(args).finally(() => applying.delete(job));
  applying.set(job, p);
  return p;
}

async function applyJob({ path, payload } = {}) {
  const scene = payload?.sceneUuid ? await fromUuid(payload.sceneUuid).catch(() => null) : null;
  if (!scene) throw Object.assign(new Error(`Scene ${payload?.sceneUuid} not found.`), { permanent: true });
  const made = S.splashRecord(scene).items.find((i) => i.id === payload.jobId);
  if (made) return { scene, path: made.path };
  const res = await fetch((await import("../upscale/upscale-flow.mjs")).fileUrl(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  const blob = await res.blob();
  if (!keepRawFiles() && isTombBlob(blob)) throw Object.assign(new Error(`The raw picture ${path} was emptied after use.`), { permanent: true, code: "rawEmptied" });
  const { path: saved } = await saveImageBlobEx(blob, { dir: dir(), name: slugWith(scene.name, "-splash", "splash"), optimize: outputOptsFromConfig(getConfig(S.SPLASH_TYPE_KEY)) });
  await addSplash(scene, { path: saved, style: payload.styleId ?? "", job: payload.jobId });
  await dropUsedRaw(path);
  return { scene, path: saved };
}

/** The batches window's "open": the scene's splash, else its window again. */
async function openSplashScene(payload) {
  const scene = payload?.sceneUuid ? await fromUuid(payload.sceneUuid).catch(() => null) : null;
  if (!scene) return null;
  const item = S.splashRecord(scene).items.find((i) => i.id === payload.jobId);
  return item ? previewSplash(scene, item.id) : newSplash(scene);
}
