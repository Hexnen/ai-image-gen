// W7-A/W7-B AI Tile: przygotowanie zadania (otoczenie z obrysem, prompt), Fast / Batch, zapis pliku i wklejenie Tile.
// UI w tile-app.mjs, rysowanie w tile-draw.mjs, czysta geometria w tile-core.mjs.
// W7-B: do modelu idzie JEDEN obraz (otoczenie zaznaczenia z czerwonym obrysem), bez drugiego obrazu.
// Maska odręczna (2026-12, tile-mask.mjs): czerwona linia obiega namalowany kształt, prompt dostaje MASK_PROMPT, OpenAI
// dodatkowo `mask` (PNG z alfą w rozmiarze obrazu); kafelek zawsze zostawia tylko piksele w masce (processResult).
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { getKey } from "../settings.mjs";
import { getConfig, fitConfig } from "../config-store.mjs";
import * as providers from "../providers/index.mjs";
import { executeGeneration, estimateInfo } from "../generate-flow.mjs";
import { submitBatch } from "../batch/index.mjs";
import { saveImageBlobEx, slug } from "../save-image.mjs";
import { releaseHeld } from "../batch/now-hold.mjs";
import { itemDescription } from "../batch/secrets.mjs";
import { outputOptsFromConfig, statsPatch } from "../optimize.mjs";
import { updateCall } from "../call-log.mjs";
import {
  TILE_TYPE_KEY, INPUT_IMAGES, planRegion, positionText, inputEstimate, tileData, renderTilePrompt, tilePromptTemplate,
  gridInEdit, packGeometry, unpackGeometry, validShape, normalizeTileOptions, normalizeStrokes, strokesIn, strokesToImage,
  guideUsed, tileRectFor, GUIDE_PROMPT, MASK_PROMPT, outlineBands
} from "./tile-core.mjs";
import { maskIn, rasterMask, outlineOf, maskPng, packMask, unpackMask, coverage, layerRGBA, MASK_COLOR, MASK_OVERLAY_ALPHA } from "./tile-mask.mjs";
import { captureRegion, outlinedImage, processResult, canvasToBlob, canvasFromRGBA, measureExpansion, sceneLevel } from "./tile-image.mjs";

import { TILE_FLAG } from "./tile-fade.mjs";
import { sceneModeOf } from "../scene/scene-mode.mjs";
import { levelsForNew } from "../scene/theatre-core.mjs";
export { TILE_FLAG };
/**
 * Test seam (dev/live checks only): `execute` replaces executeGeneration with the same arguments and result shape, so a
 * live run can check what would be sent and feed a test image without any API key or paid call. null in normal use.
 */
export const tileTestHooks = { execute: null };
/** Plik kafelka: domyślnie do 4096 px dłuższego boku (typ może ustawić inaczej w sekcji Wyjście). */
export const TILE_OUT_EDGE = 4096;

export const tileDir = (scene) => `${DATA_ROOT}/tiles/${slug(scene?.name ?? "scene", "scene")}`;

/** Opcje okna (zapamiętane w ustawieniu świata `tileOptions`), uzupełnione domyślnymi; dawny klucz `mask` pomijany. */
export function tileOptions() {
  const saved = settingGet("tileOptions", {}) ?? {};   // przed rejestracją: {}
  return normalizeTileOptions(saved);
}

export async function saveTileOptions(o) {
  const clean = normalizeTileOptions(o);
  try { await game.settings.set(MODULE_ID, "tileOptions", clean); } catch (e) { console.warn(`${MODULE_ID} | tile options not saved`, e); }
  return clean;
}

/** Konfiguracja typu „AI Tile” z rozmiarem żądania z planu. */
export function requestConfig(plan, base = getConfig(TILE_TYPE_KEY)) {
  return fitConfig({
    ...base, width: plan.request.width, height: plan.request.height, custom: false, transparent: false,
    ...(plan.request.imageSize ? { imageSize: plan.request.imageSize } : {})
  });
}

/**
 * Przygotuj zadanie: wysyłany obraz = otoczenie zaznaczenia (współczynnik `opts.context`, dopasowane do proporcji
 * modelu) z czerwonym obrysem tuż poza zaznaczeniem; prompt. Bez sieci (oprócz wczytania plików przy złożeniu z plików).
 * @param {object} p
 * @param {Scene} p.scene
 * @param {{x,y}[]} p.points  prostokąt w px sceny (4 punkty)
 * @param {object} [p.opts]   opcje okna (feather, context, count)
 * @param {string} [p.description]
 * @param {"fast"|"batch"} [p.mode]
 * @param {{w:number, pts:number[][]}[]} [p.strokes]  niebieski szkic w px sceny (tile-draw); idzie na obraz przy `opts.guide`
 * @param {{ops:object[], inv:boolean}|null} [p.mask]  maska odręczna w px sceny (tile-mask.mjs); null = cały prostokąt
 */
export async function prepareJob({ scene = canvas.scene, points, opts = tileOptions(), description = "", mode = "fast", method = "auto", strokes = [], mask = null }) {
  const v = validShape(points);
  if (!v.ok) throw new Error(game.i18n.localize(v.reason === "small" ? "AIIMG.Tile.ErrSmall" : "AIIMG.Tile.ErrShape"));
  if (!canvas.ready || canvas.scene?.id !== scene.id) throw new Error(game.i18n.localize("AIIMG.Tile.ErrScene"));
  const o = normalizeTileOptions(opts);
  const base = getConfig(TILE_TYPE_KEY);
  const bounds = canvas.dimensions.rect;
  const plan = planRegion({ points, bounds, cfg: base, factor: o.context });
  const cfg = requestConfig(plan, base);
  const tileRect = plan.bbox;
  const painted = maskIn(mask, tileRect);
  const cap = await captureRegion(plan.region, plan.edit.width, plan.edit.height, { method });
  // bugfix H-19: the background colour lives on the level in v14 (Scene#backgroundColor is deprecated, removed in v16)
  const bg = sceneLevel(scene)?.background?.color;
  const job = {
    id: foundry.utils.randomID(),
    sceneId: scene.id, sceneUuid: scene.uuid, sceneName: scene.name, levelId: sceneLevel(scene)?.id ?? "",
    points: points.map((p) => ({ x: p.x, y: p.y })),
    opts: o, mode, plan, cfg, tileRect,
    bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height },
    geom: { points, region: plan.region, tileRect, ratio: plan.ratio, feather: o.feather, mask: painted },
    mask: painted,
    capture: cap.canvas, background: bg ?? "#000000", captureMethod: cap.method,
    strokes: normalizeStrokes(strokes),
    input: inputEstimate(cfg, plan.edit),
    description
  };
  await composeSend(job);
  job.prompt = buildJobPrompt(job, description);
  return job;
}

/**
 * Wysyłany obraz zadania z jego wycinka (bez ponownego renderu): obrys + szkic, gdy `job.opts.guide` i są kreski w
 * prostokącie. Ustawia `job.guide`, `job.send`, `job.sendBlob`.
 * Maska odręczna (`job.mask`): czerwona linia tuż POZA maską zamiast pasów prostokąta (tej samej grubości), podgląd maski
 * do okna (`job.maskView`) i, tylko dla OpenAI, `job.maskBlob` = PNG w rozmiarze wysyłanego obrazu, alfa 0 = wolno malować.
 */
export async function composeSend(job) {
  const used = guideUsed(job.opts, job.strokes, job.tileRect);
  const { width: w, height: h } = job.capture;
  const guide = used ? strokesToImage(strokesIn(job.strokes, job.tileRect), job.plan.region, w, h) : null;
  job.guide = used;
  job.maskBlob = null;
  job.maskView = null;
  let outline = null;
  if (job.mask) {
    const M = rasterMask(job.mask, job.plan.region, w, h, job.tileRect);
    if (!coverage(M)) throw new Error(game.i18n.localize("AIIMG.Tile.ErrMaskEmpty"));
    outline = outlineOf(M, w, h, outlineBands(job.plan.sel, w, h).lw);
    if (job.cfg.provider === "openai") job.maskBlob = new Blob([await maskPng(M, w, h)], { type: "image/png" });
    job.maskView = await canvasToBlob(canvasFromRGBA(layerRGBA(M, MASK_COLOR, MASK_OVERLAY_ALPHA), w, h), "image/png");
  }
  job.send = outlinedImage(job.capture, job.plan.sel, job.background, guide, outline);
  job.sendBlob = await canvasToBlob(job.send, "image/png");
  return job;
}

/** Przełącznik szkicu, nowe kreski albo maska (null = bez maski): nowy wysyłany obraz i prompt (wycinek zostaje). */
export async function setJobGuide(job, { guide = job.opts.guide, strokes = job.strokes, mask = job.mask } = {}) {
  job.opts = { ...job.opts, guide: !!guide };
  job.strokes = normalizeStrokes(strokes);
  job.mask = maskIn(mask, job.tileRect);
  job.geom = { ...job.geom, mask: job.mask };
  await composeSend(job);
  job.prompt = buildJobPrompt(job, job.description);
  return job;
}

export function buildJobPrompt(job, description) {
  const scene = game.scenes.get(job.sceneId);
  const base = getConfig(TILE_TYPE_KEY);
  return renderTilePrompt(tilePromptTemplate(base.promptTemplate), {
    description,
    grid: gridInEdit(scene?.grid?.size ?? 100, job.plan.edit, job.plan.region),
    distance: scene?.grid?.distance ?? "", units: scene?.grid?.units ?? "",
    scene: job.sceneName,
    pos: positionText(job.plan.sel),
    guide: job.guide ? GUIDE_PROMPT : "",
    mask: job.mask ? MASK_PROMPT : "",
    // 2026-12-08: a theatre-of-the-mind scene is no battle map and has no grid scale ({view}, {scale}: tile-core.mjs)
    mode: sceneModeOf(scene, job.levelId)
  });
}

export { INPUT_IMAGES };

/** Szacunek kosztu (USD) dla UI: ta sama cena co w oknie generowania i w sprawdzaniu limitów (`.limit`, N4/F8). */
export function estimateJob(job, count = 1, mode = "fast") {
  const refs = (job.cfg.refs?.length ?? 0) + INPUT_IMAGES;
  return estimateInfo(job.cfg, refs, mode === "batch" ? "batch" : "sync").limit * count;
}

export function readinessFor(cfg) {
  return {
    hasKey: !!getKey(cfg.provider),
    providerLabel: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider,
    modelLabel: providers.listModels(cfg.provider).find((m) => m.id === cfg.model)?.label ?? cfg.model,
    canBatch: providers.supportsBatchFor(cfg.provider, cfg.model),
    noBatchReason: providers.noBatchReason(cfg.provider, cfg.model)
  };
}

const metaFor = (job) => ({
  system: MODULE_ID, docType: "tile", name: `ai-tile-${slug(job.sceneName, "scene")}`, typeKey: TILE_TYPE_KEY,
  description: String(job.description ?? "").trim()
});

/**
 * Fast: `count` wariantów; każdy od razu przetworzony do kanwy kafelka (w pamięci, nic na dysku).
 * @returns {Promise<{candidates:{index, blob, tile:HTMLCanvasElement, cost, logId}[], failed, cost}>}
 */
export async function generateTileVariants(job, { count = 1, signal } = {}) {
  const doc = { name: `AI Tile: ${job.sceneName}`, uuid: job.sceneUuid, documentName: "Scene", type: "tile" };
  const res = await (tileTestHooks.execute ?? executeGeneration)({
    // on disk as it arrives (batch/now-hold.mjs): accepted after a reload, it is pasted on this scene as a batch result is
    resume: { tile: tileGeometry(job) },
    doc, description: job.description ?? "", key: TILE_TYPE_KEY, cfg: job.cfg, prompt: job.prompt, meta: metaFor(job),
    count, extraRefs: [], signal, runKind: "fast", caller: "ai-tile",
    editImage: job.sendBlob, mask: job.maskBlob ?? undefined
  });
  const out = [];
  const failed = [...res.failed];
  for (const c of res.candidates) {
    try {
      const made = { index: c.index, blob: c.blob, cost: c.cost, logId: c.logId, ...(c.held ? { held: c.held } : {}), ...(await processCandidate(job, c.blob)) };
      // the file that waits is the tile as it would be pasted, not the model's whole picture
      if (c.held) await c.held.hold.replace(c.held.id, made.tile, tileSaveOpts(job.cfg), { logId: c.logId });
      out.push(made);
    } catch (e) {
      await releaseHeld([c]);   // paid for: listed in Pracownia
      failed.push({ index: c.index, error: `Could not process the image: ${e.message}` });
    }
  }
  return { candidates: out, failed, cost: res.cost };
}

/**
 * Jeden wynik modelu -> kanwa kafelka + prostokąt (px sceny). Zmiany modelu poza obrysem są mierzone zawsze
 * (`measureExpansion`, W9). Właściciel 2026-11-27: przy `crop` (domyślnie, `job.opts.crop`) kafelek = dokładnie
 * zaznaczenie (czerwona ramka); bez niego prostokąt rośnie o te zmiany, jak w W9. Wynik zapamiętany w `views` na
 * wariant przycięcia, więc przełącznik w oknie wersji nie liczy drugi raz.
 * @returns {Promise<{tile:HTMLCanvasElement, rect:{x,y,width,height}, expansion:object|null, crop:boolean}>}
 */
export async function processCandidate(job, blob, { crop = job.opts?.crop !== false, expansion: known } = {}) {
  const bmp = await createImageBitmap(blob);
  try {
    let expansion = known ?? null;
    // with a freehand mask the tile is always the rectangle (only mask pixels change): no change analysis
    if (known === undefined && job.send && !job.mask) {
      try {
        const e = measureExpansion(job.send, bmp, job.geom, { bounds: job.bounds });
        expansion = { expanded: e.expanded, rect: e.rect, grow: e.grow, threshold: e.diff.threshold, noise: e.diff.noise };
      } catch (e) { console.warn(`${MODULE_ID} | AI Tile: change analysis failed, tile = selection`, e); }
    }
    const rect = tileRectFor({ tileRect: job.tileRect, expansion, crop, masked: !!job.mask });
    const { canvas: tile } = await processResult(bmp, { ...job.geom, tileRect: rect }, { maxEdge: outEdge(job.cfg) });
    return { tile, rect, expansion, crop: !!crop };
  } finally {
    bmp.close?.();
  }
}

/**
 * Okno wersji: ten sam wynik modelu z przycięciem albo bez. Zmienia kandydata w miejscu (tile, rect, crop); plik zapisu
 * powstaje z `cand.tile` dopiero przy akceptacji.
 */
export async function setCandidateCrop(job, cand, crop) {
  cand.views ??= {};
  const key = crop ? "crop" : "full";
  if (!cand.views[cand.crop ? "crop" : "full"] && cand.tile) cand.views[cand.crop ? "crop" : "full"] = { tile: cand.tile, rect: cand.rect };
  let v = cand.views[key];
  if (!v) {
    const same = !crop && !cand.expansion?.expanded;   // nic poza ramką: ten sam kafelek co przycięty
    v = same && cand.views.crop ? cand.views.crop : await processCandidate(job, cand.blob, { crop, expansion: cand.expansion ?? null });
    cand.views[key] = { tile: v.tile, rect: v.rect };
  }
  cand.tile = v.tile;
  cand.rect = v.rect;
  cand.crop = !!crop;
  return cand;
}

const outEdge = (cfg) => (Number(cfg?.outMaxEdge) > 0 ? Math.min(Number(cfg.outMaxEdge), 8192) : TILE_OUT_EDGE);

/** Ustawienia zapisu pliku kafelka: z typu, alfa wymuszona (JPEG -> WebP). */
export function tileSaveOpts(cfg) {
  const o = { ...outputOptsFromConfig(cfg), alpha: true };
  if (o.format === "jpeg") o.format = "webp";
  return o;
}

/**
 * Wklej Tile na scenie (idempotentnie po `flags.<mod>.aiTile.key`: ponowienie batcha nie tworzy duplikatu).
 * `levelId` = the level it was made on: on a scene with theatre pictures the tile goes there, whatever level the GM looks at
 * when it is pasted (unknown = the map).
 * @returns {Promise<TileDocument>}
 */
export async function createTile(scene, tileRect, path, info = {}, levelId = "") {
  if (!scene) throw new Error(game.i18n.localize("AIIMG.Tile.ErrSceneGone"));
  if (info.key) {
    const dup = scene.tiles.find((t) => t.getFlag?.(MODULE_ID, TILE_FLAG)?.key === info.key);
    if (dup) return dup;
  }
  const data = tileData({
    bbox: tileRect, src: path,
    existing: scene.tiles.contents.map((t) => ({ elevation: t.elevation, sort: t.sort })),
    flags: { [MODULE_ID]: { [TILE_FLAG]: { ...info, createdAt: Date.now() } } }
  });
  const levels = levelsForNew(scene, scene.levels?.get?.(levelId) ?? null);
  if (levels.length) data.levels = levels;
  const [doc] = await scene.createEmbeddedDocuments("Tile", [data]);
  return doc;
}

/** Akceptuj wariant Fast: zapis pliku (optymalizacja z typu) + Tile. @returns {Promise<{path, tile}>} */
export async function acceptVariant(job, cand) {
  const scene = game.scenes.get(job.sceneId);
  // the tile canvas goes to the saver as it is (fix 2026-12-09: no PNG in between, the saver encodes it once)
  const { path, stats } = await saveImageBlobEx(cand.tile, { dir: tileDir(scene), name: `ai-tile-${slug(job.description || "tile", "tile").slice(0, 32)}`, optimize: tileSaveOpts(job.cfg) });
  if (cand.logId) await updateCall(cand.logId, { ...statsPatch(stats), resultPath: path }).catch(() => {});
  const tile = await createTile(scene, cand.rect ?? job.tileRect, path, {
    key: `${job.id}-${cand.index}`, prompt: String(job.description ?? "").slice(0, 500), provider: job.cfg.provider, model: job.cfg.model
  }, job.levelId);
  return { path, tile };
}

// ---------- Batch ----------

/** What a record keeps to cut and paste a result later (a batch, or a "Now" picture that waited on disk). */
const tileGeometry = (job) => packGeometry({ sceneId: job.sceneId, bbox: job.tileRect, region: job.plan.region, ratio: job.plan.ratio, points: job.points, levelId: job.levelId, feather: job.geom.feather, mask: packMask(job.mask, job.tileRect) });

/**
 * Wyślij zadanie jako batch (jak Batch w oknie generacji): ten sam jeden obraz z obrysem, bez zmniejszania. Maska odręczna
 * jedzie w geometrii rekordu (`meta.tile.mask`, packMask), więc wynik batcha jest przycinany tą samą maską; OpenAI
 * dostaje też PNG maski (batch/openai.mjs `mask`).
 */
export async function submitTileBatch(job, { count = 1 } = {}) {
  if (!providers.supportsBatchFor(job.cfg.provider, job.cfg.model)) throw new Error(game.i18n.localize("AIIMG.Tile.ErrNoBatch"));
  const prompt = buildJobPrompt(job, job.description);
  const geometry = tileGeometry(job);
  const refs = [job.sendBlob];
  const meta = metaFor(job);
  const items = Array.from({ length: count }, (_, i) => ({
    id: foundry.utils.randomID(),
    prompt, refs, ...(job.maskBlob ? { mask: job.maskBlob } : {}), width: job.cfg.width, height: job.cfg.height, quality: job.cfg.quality, transparent: false,
    imageSize: job.cfg.imageSize, thinkingLevel: job.cfg.thinkingLevel,
    target: { uuid: job.sceneUuid, field: "tile" },
    meta: { ...meta, tile: geometry, ...(count > 1 ? { variant: i + 1, variants: count } : {}) }
  }));
  return submitBatch({ provider: job.cfg.provider, model: job.cfg.model, items, pick: count > 1 });
}

/** Geometria z rekordu batcha -> to, czego potrzebuje processResult / createTile. */
export function geomFromMeta(tile) {
  const g = unpackGeometry(tile);
  return { points: g.points, region: g.region, tileRect: g.bbox, ratio: g.ratio, feather: g.feather, sceneId: g.sceneId, levelId: g.levelId ?? "", mask: unpackMask(g.mask, g.bbox) };
}

/**
 * Gałąź tile w batch/apply.mjs: przetworzenie wyniku, zapis (do kandydatów przy `rec.pick`) i Tile.
 * Kontrakt jak applyBatchItem: {ok, path, candidate?, stats?, error?, permanent?}.
 */
export async function applyTileBatchItem(item, blob, rec, savedPath, { candidateDir, gate } = {}) {
  const geom = geomFromMeta(item.meta.tile);
  const scene = game.scenes.get(geom.sceneId);
  let path = savedPath, stats = null;
  try {
    if (!scene) return { ok: false, error: `Document not found: Scene ${geom.sceneId}`, permanent: true };
    if (!path) {
      const cfg = getConfig(TILE_TYPE_KEY);
      const { canvas: tile } = await processResult(blob, geom, { maxEdge: outEdge(cfg) });
      const r = await saveImageBlobEx(tile, { dir: rec?.pick ? candidateDir(rec.id) : tileDir(scene), name: item.meta?.name ?? "ai-tile", optimize: tileSaveOpts(cfg) });
      path = r.path; stats = r.stats;
    }
    if (rec?.pick) return { ok: true, path, candidate: true, stats };
    if (gate && !(await gate(path))) return { ok: false, lost: true, path, stats };   // D160: batch apply intent (ingest.mjs)
    await createTile(scene, geom.tileRect, path, { key: `${rec?.id}-${item.id}`, batchId: rec?.id, prompt: itemDescription(rec?.id, item).slice(0, 500), provider: rec?.provider, model: rec?.model }, geom.levelId);
  } catch (e) {
    return { ok: false, error: String(e?.message ?? e), path, ...(e?.reason ? { reason: e.reason } : {}) };
  }
  return { ok: true, path, stats };
}
