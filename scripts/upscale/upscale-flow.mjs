// Upscale dowolnego obrazu modułu (mapa sceny, portret, token, przedmiot, makro, kafelek): przygotowanie (plan + koszt),
// kafle Teraz (wspólny rdzeń executeGeneration: budżet, limity, log, koszt) i Batch (api.submitImageBatch + obsługa
// wyników), stan zadania we fladze dokumentu (wznawianie), składanie w workerze, zapis pliku i podmiana obrazu
// (z powrotem jednym kliknięciem). UI: upscale-app.mjs; czysta logika: upscale-core.mjs; ustawienia: zakładka Upscale
// typu (cfg.upscale).
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { getConfig, fitConfig, renderPrompt } from "../config-store.mjs";
import { getKey } from "../settings.mjs";
import * as providers from "../providers/index.mjs";
import { executeGeneration, estimateInfo, loadRefs } from "../generate-flow.mjs";
import { submitBatch } from "../batch/index.mjs";
import { batchApplyHandler } from "../batch/external.mjs";
import { getBatch, isActive, listBatches, TERMINAL } from "../batch/record.mjs";
import { holdsRetry } from "../batch/outcome.mjs";
import { saveImageBlobEx, slug, tombstoneFile, fileBytes, uploadOrThrow, ensureDir } from "../save-image.mjs";
import { statsPatch, BIG_QUALITY } from "../optimize.mjs";
import { updateCall, logFreeRun } from "../call-log.mjs";
import { redact } from "../redact.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { tokenKeyOf } from "../history-core.mjs";
import { sceneLevel } from "../tile/tile-image.mjs";
import { TILE_TYPE_KEY } from "../tile/tile-core.mjs";
import { sceneTypeKey } from "../scene/scene-mode.mjs";
import { restoreDecision, buriedBy, readChain, upscalePicture, upscaleKeep, upscaleSource, staleSource, settleHistory } from "../scene/map-chain.mjs";
import {
  UPSCALE_TYPE_KEY, UPSCALE_APPLY_ID, UPSCALE_FLAG, planUpscale, requestEdge, costEstimate, inputImages, newJobState,
  sameJob, jobProgress, todoTiles, withTile, resultName, isVideoPath, upscaleDescription, normalizeUpscaleOptions,
  normalizeUpscaleSettings, TILE_STATUS, GEMINI_DEFAULT_SIZE, engineOf, canClearTiles, withTilesCleared,
  tilesToClear, TILE_FILE_RE, TOMB_MAX_BYTES, JOB_DIR_RE, JOB_MARKER, jobMarker, upscaleJobIdsOf, busyJobIds, sweepJobDirs,
  fromStoredJob, jobChanges, stitchPad, keptRecord
} from "./upscale-core.mjs";
import { RUNWARE, RUNWARE_LABEL, UPSCALE_TILE, fitRunwareModel, runwareModel, estimateTask } from "../runware/runware-core.mjs";
import { runwareTask } from "../runware/runware-client.mjs";
import { STEPPE, STEPPE_MODEL, normalizeHff, steppeTile, jobPad, browserJob } from "./steppe-core.mjs";
import { fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { serial as makeSerial, timedWrite, deletion } from "../sync/doc-write.mjs";
import { workerClient } from "../img/worker-client.mjs";

/** Live checks / tests: `execute` replaces executeGeneration for the paid tiles (same arguments; never a paid call). */
export const upscaleTestHooks = { execute: null };

/** Kafle Teraz naraz (limity zapytań dostawców; wynik i tak czeka na najwolniejszy). */
export const TILE_CONCURRENCY = 2;
export const FIELD_BACKGROUND = "background";
export const FIELD_PROTO_TOKEN = "prototypeToken.texture.src";

// ---------- cel: dokument + pole obrazu ----------

/**
 * Cel upscale'u: dokument, pole obrazu i typ (którego zakładka Upscale daje ustawienia).
 *  - Scene: tło poziomu (oglądany albo pierwszy; `levelId`), typ wg trybu sceny (scene-mode.mjs: „Mapa sceny”
 *    UPSCALE_TYPE_KEY albo „Teatr umysłu” TOTM_TYPE_KEY, każdy z własnym promptem upscale)
 *  - Actor: `img` (portret, typ aktora) albo `prototypeToken.texture.src` (typ tokenu aktora)
 *  - Item / Macro: `img` (typ dokumentu)
 *  - Token (na scenie): `texture.src`, typ tokenu jego aktora
 *  - Tile: `texture.src`, typ „AI Tile”
 * @returns {{doc, field, levelId, typeKey, kind:"scene"|"image", flag:string, name:string}}
 */
export function targetFor(doc, { field, levelId } = {}) {
  const dn = doc?.documentName;
  if (dn === "Scene") {
    const level = (levelId && doc.levels?.get?.(levelId)) || sceneLevel(doc);
    return { doc, field: FIELD_BACKGROUND, levelId: level?.id ?? "", level, typeKey: sceneTypeKey(doc, level?.id), kind: "scene", flag: UPSCALE_FLAG, name: doc.name };
  }
  if (dn === "Token") {
    const key = doc.actor ? tokenKeyOf(resolveTypeKey(doc.actor)) ?? resolveTypeKey(doc.actor) : null;
    return { doc, field: "texture.src", typeKey: key ?? UPSCALE_TYPE_KEY, kind: "image", flag: UPSCALE_FLAG, name: doc.name };
  }
  if (dn === "Tile") return { doc, field: "texture.src", typeKey: TILE_TYPE_KEY, kind: "image", flag: UPSCALE_FLAG, name: doc.parent?.name ? `${doc.parent.name}: Tile` : "Tile" };
  const f = field ?? "img";
  const key = resolveTypeKey(doc);
  if (f === FIELD_PROTO_TOKEN) return { doc, field: f, typeKey: tokenKeyOf(key) ?? key, kind: "image", flag: `${UPSCALE_FLAG}Token`, name: doc.name };
  return { doc, field: f, typeKey: key, kind: "image", flag: UPSCALE_FLAG, name: doc.name };
}

/** Ścieżka obrazu celu (dla sceny: tło poziomu). */
export function sourceOf(t) {
  if (t.kind === "scene") return (t.level ?? sceneLevel(t.doc))?.background?.src ?? "";
  return String(foundry.utils.getProperty(t.doc, t.field) ?? "");
}

/** Ustaw obraz celu (wymiary dokumentu bez zmian). */
export async function setSource(t, path) {
  if (t.kind === "scene") {
    const level = (t.levelId && t.doc.levels?.get?.(t.levelId)) || sceneLevel(t.doc);
    if (!level) throw new Error(L("AIIMG.Upscale.ErrNoBackground"));
    return level.update({ "background.src": path });
  }
  return t.doc.update({ [t.field]: path });
}

export const upscaleDir = (t) => `${DATA_ROOT}/upscale/${slug(`${t.doc?.documentName ?? "doc"}-${t.doc?.name ?? t.name ?? ""}`, "image")}`;

/** Ustawienia zakładki Upscale typu celu (mapa sceny: domyślnie limit 8192 i szablon mapy, z rejestracji typu). */
export function settingsOf(t) {
  try { return normalizeUpscaleSettings(getConfig(t.typeKey)?.upscale); } catch { return normalizeUpscaleSettings({}); }
}

// ---------- worker ----------

// cleanup AIG-11: the plumbing is the shared img/worker-client.mjs: no guard (no main-thread fallback: a constructor error
// fails the call), not sticky (a crashed worker is started again by the next call), progress messages, release when idle
const upscaleWorker = workerClient(new URL("./upscale-worker.mjs", import.meta.url), {
  name: "aiimg-upscale", guard: false, sticky: false,
  answer: (d) => (d.progress ? { progress: d.progress }
    : d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { tile: d.tile }) }),
  onCrash: (ev) => new Error(ev?.message || "Upscale worker failed.")
});

/** Wywołanie workera. */
export function rpc(op, arg = {}, { onProgress } = {}) {
  // still in use: the window that issues this call releases it when it closes (the client cancels a pending release)
  return upscaleWorker.call({ op, ...arg }, null, { onProgress });
}

/** Zwolnij pamięć workera (obraz w ImageBitmap). */
export function releaseWorker() {
  // bughunt r5: every Upscale window shares this worker; another window's run / stitch may still be waiting on it: stop
  // only when idle (each tile / stitch names its image, so a fresh worker reloads it)
  upscaleWorker.release();
}

/** Adres pliku z Data dla workera (ten sam serwer; prefiks trasy Foundry). */
export function fileUrl(path) {
  const p = String(path ?? "");
  // a blob: URL = a raw held in memory (save-image.mjs saveRawImageEx, "Keep the raw model file" off)
  if (/^(https?:\/\/|blob:)/i.test(p)) return p;
  return new URL(foundry.utils.getRoute(p.replace(/^\/+/, "")), globalThis.location.origin).href;
}

// ---------- konfiguracja żądania, koszt ----------

/**
 * Konfiguracja jednego żądania kafla: dostawca / model / jakość / rozmiar Gemini z zakładki Upscale (puste = jak
 * w zakładce Obraz) albo z zadania (`over`, wznawianie), kwadrat R×R, BEZ referencji typu (upscale ma trzymać obraz,
 * nie styl referencji; i nie płacić za nie przy każdym kaflu), szablon promptu z zakładki Upscale.
 */
export function requestConfig(typeKey, up = normalizeUpscaleSettings({}), over = {}, base = getConfig(typeKey)) {
  const provider = over.provider || up.provider || base.provider;
  // Steppe (in this browser, P21): no key, no price, no prompt; R = output side of one model tile
  if (provider === STEPPE) {
    const R = requestEdge(STEPPE);
    return { cfg: { provider: STEPPE, model: STEPPE_MODEL, quality: "", imageSize: "", hff: normalizeHff(over.hff ?? up.hff), promptTemplate: "", refs: [], width: R, height: R }, R };
  }
  // Runware (2026-12-06): an upscale model (AIR id in `model`; unknown = Real-ESRGAN), no prompt, no references
  if (provider === RUNWARE) {
    const R = requestEdge(RUNWARE);
    return { cfg: { provider: RUNWARE, model: fitRunwareModel("upscale", over.model || up.model), quality: "", imageSize: "", promptTemplate: "", refs: [], width: R, height: R }, R };
  }
  let model = over.model || up.model || (provider === base.provider ? base.model : providers.defaultModelId(provider));
  if (!providers.listModels(provider).some((m) => m.id === model)) model = providers.defaultModelId(provider);
  const quality = over.quality || up.quality || base.quality;
  const imageSize = over.imageSize || up.imageSize || (provider === "gemini" ? GEMINI_DEFAULT_SIZE : base.imageSize);
  let cfg = fitConfig({ ...base, provider, model, quality, imageSize, refs: [], width: 1024, height: 1024, custom: false, transparent: false, promptTemplate: up.prompt });
  const R = requestEdge(cfg.provider, cfg.imageSize);
  cfg = fitConfig({ ...cfg, width: R, height: R });
  return { cfg, R };
}

/** Koszt jednego kafla (ten sam szacunek co limity: estimateInfo().limit). */
export function perTileEstimate(cfg, opts, mode = "fast") {
  if (cfg?.provider === STEPPE) return 0;
  // Runware: documented price of a full UPSCALE_TILE² tile at the factor sent (edge tiles are full tiles too)
  if (cfg?.provider === RUNWARE) return estimateTask("upscale", { model: cfg.model, w: UPSCALE_TILE, h: UPSCALE_TILE, factor: normalizeUpscaleOptions(opts).scale }).usd;
  return estimateInfo(cfg, (cfg.refs?.length ?? 0) + inputImages(opts), mode === "batch" ? "batch" : "sync").limit;
}

export function readinessFor(cfg) {
  if (cfg?.provider === STEPPE) {
    return { hasKey: true, local: true, providerLabel: L("AIIMG.Steppe.Label"), modelLabel: STEPPE_MODEL, canBatch: false, noBatchReason: "local" };
  }
  if (cfg?.provider === RUNWARE) {
    return { hasKey: !!getKey(RUNWARE), providerLabel: RUNWARE_LABEL, modelLabel: runwareModel("upscale", cfg.model)?.label ?? cfg.model, canBatch: false, noBatchReason: "provider" };
  }
  return {
    hasKey: !!getKey(cfg.provider),
    providerLabel: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider,
    modelLabel: providers.listModels(cfg.provider).find((m) => m.id === cfg.model)?.label ?? cfg.model,
    canBatch: providers.supportsBatchFor(cfg.provider, cfg.model),
    noBatchReason: providers.noBatchReason(cfg.provider, cfg.model)
  };
}

/**
 * The prompt of one tile. Map variants (variant/variant-flow.mjs) set `cfg.promptType` ({type}: what the picture is, by the
 * scene's mode) and `cfg.contextPrompt` (their own sentence about the context picture, added after the template, so
 * {description} is the GM's text alone).
 */
export function promptOf(cfg, opts) {
  if (cfg.provider === STEPPE || cfg.provider === RUNWARE) return "";
  const o = normalizeUpscaleOptions(opts);
  const own = typeof cfg.contextPrompt === "string";
  const text = renderPrompt(cfg.promptTemplate, { description: own ? o.hint.trim() : upscaleDescription(o), type: cfg.promptType ?? "" }).trim();
  return own && o.context ? `${text} ${cfg.contextPrompt}`.trim() : text;
}

/** The request builder of a target: its own (`t.request`, map variants) or the upscale's. */
const requestOf = (t) => (typeof t?.request === "function" ? t.request : requestConfig);
/** What a job is for (call log `caller`, tile names): "upscale" or the caller's kind ("variant"). */
const jobKind = (st) => st?.kind || "upscale";

// ---------- Steppe (w tej przeglądarce, WebGPU) ----------

let probe = { at: 0, value: null, pending: null };
/** Zapomnij ostatnie sprawdzenie (np. „Sprawdź ponownie”). */
export function forgetSteppeProbe() { probe = { at: 0, value: null, pending: null }; }

/**
 * Czy Steppe ruszy w tej przeglądarce: {ok, reason} (reason: reload | noWebGPU | noF16 | noModel | download). Wynik
 * pamiętany 20 s (okno i potok pytają często). `fresh` = zapytaj od nowa. Nic nie pobiera. `noDownload` (potok): model,
 * którego jeszcze nie ma w tej przeglądarce, a musiałby przyjść z internetu = "download".
 */
export async function steppeReady({ fresh = false, noDownload = false } = {}) {
  const ask = async () => {
    const { probeSteppeWeb } = await import("./steppe-web.mjs");
    return probeSteppeWeb().catch((e) => ({ ok: false, reason: "noWebGPU", detail: String(e?.message ?? e) }));
  };
  let value;
  if (!fresh && probe.value && Date.now() - probe.at < 20_000) value = probe.value;
  else if (!fresh && probe.pending) value = await probe.pending;
  else {
    const pending = ask();
    probe = { ...probe, pending };
    value = await pending;
    probe = { at: Date.now(), value, pending: null };
  }
  if (noDownload && value.ok) {
    const { probeSteppeWeb } = await import("./steppe-web.mjs");
    return probeSteppeWeb({ noDownload: true });
  }
  return value;
}

/** Ostatnia znana odpowiedź (bez czekania; null = jeszcze nie wiadomo). Odświeża w tle, `onChange` gdy inna. */
export function steppeReadyNow(onChange) {
  const v = probe.value;
  if ((!v || Date.now() - probe.at > 20_000) && !probe.pending) {
    const was = v?.reason ?? null;
    steppeReady().then((n) => { if ((n?.reason ?? null) !== was) onChange?.(n); }).catch(() => {});
  }
  return v;
}

/** Tekst dla MG, czemu Steppe nie ruszy. */
export const steppeProblemText = (r) => (r?.ok ? "" : L(`AIIMG.Steppe.Why.${r?.reason || "noWebGPU"}`));

/**
 * Przygotowanie okna: wymiary obrazu (worker), plan kafli, koszt, ewentualny zapisany stan do wznowienia.
 * `opts` = opcje tego biegu (domyślnie z zakładki Upscale typu).
 */
export async function prepareUpscale(target, { opts, mode = "fast", provider = "", source = "", whole = false, extra = null, sweep = true } = {}) {
  const t = target;
  const current = sourceOf(t);
  if (!current) throw new Error(L(t.kind === "scene" ? "AIIMG.Upscale.ErrNoBackground" : "AIIMG.Upscale.ErrNoImage"));
  if (isVideoPath(current)) throw new Error(L("AIIMG.Upscale.ErrVideo"));
  const up = settingsOf(t);
  const o = normalizeUpscaleOptions(opts ?? up);
  const state = readState(t);
  // obraz w użyciu to wynik upscale'u (tego zadania albo poprzedniego, który przejęło: priorResult): źródłem nadal jest oryginał
  // `source` (map variants): the picture to change (the level's original when it shows one of its variants)
  const src = source || upscaleSource(state, current);
  const dims = await rpc("load", { url: fileUrl(src) });
  const { cfg, R } = requestOf(t)(t.typeKey, up, { ...(provider ? { provider } : {}), ...(whole ? { aspect: dims.w / dims.h } : {}) });
  const plan = planUpscale({ srcW: dims.w, srcH: dims.h, R, opts: o, engine: [STEPPE, RUNWARE].includes(cfg.provider) ? cfg.provider : "", whole });
  const prompt = promptOf(cfg, o);
  const resumable = !!state && sameJob(state, { src, plan, cfg, opts: o, field: t.field, prompt });
  if (sweep) sweepTiles(t);   // D192: tiles of finished jobs of this target (in the background, once per folder per page load); `sweep` false = only pricing
  // Steppe: can this browser run it (the window says why not; the pipeline skips the step)
  const steppe = cfg.provider === STEPPE ? await steppeReady() : null;
  return { target: t, src, current, srcW: dims.w, srcH: dims.h, alpha: !!dims.alpha, up, cfg, plan, opts: o, prompt, perTile: perTileEstimate(cfg, o, mode), state, resumable, steppe, extra };
}

/** Koszt całego zadania lub reszty (kafle do zrobienia). */
export function estimateRun(prep, mode = "fast") {
  const per = perTileEstimate(prep.cfg, prep.opts, mode);
  const n = prep.resumable ? todoTiles(prep.state, { includeBatch: batchFinished(prep.state) }).length : prep.plan.tiles.length;
  return costEstimate(n, per);
}

// ---------- stan zadania (flaga dokumentu) ----------

/** AIG-7: the flag is stored per tile (upscale-core jobChanges); old whole-object data is read the same way. */
export const readState = (t) => fromStoredJob(t?.doc?.getFlag?.(MODULE_ID, t.flag) ?? null);
const serial = makeSerial();   // C6: sync/doc-write.mjs

/** Zmiana stanu po kolei (kafle kończą się równolegle): fn(stan) -> nowy stan (undefined = bez zmiany, null = usuń). */
export function updateState(t, fn) {
  return serial(async () => {
    const cur = readState(t);
    const next = fn(cur);
    if (next === undefined || next === cur) return cur;
    // P20 D113: a lost answer (F18) never holds this queue for good
    if (next === null) await timedWrite(t.doc.unsetFlag(MODULE_ID, t.flag));
    else {
      // AIG-7 (S5 keyed writes): only the job fields and tiles this change touches travel, so a tile another page
      // finishes meanwhile (a batch result, a Teraz run in another tab) is never written over with this page's copy
      const upd = jobChanges(`flags.${MODULE_ID}.${t.flag}`, t.doc.getFlag(MODULE_ID, t.flag), next, deletion);
      if (Object.keys(upd).length) await timedWrite(t.doc.update(upd));
    }
    return readState(t);
  });
}

/**
 * Nowe zadanie. Stary stan usunięty; D210: zastąpione zadanie (sklejone czy niezakończone) nie może już być wznowione,
 * więc jego kafle idą na nagrobki (w tle; wynik zostaje). Znacznik `job.json` (D211) dopiero PO zapisie stanu: folder ze
 * znacznikiem zawsze ma już swój stan w świecie, więc sprzątanie w innej karcie go nie ruszy.
 */
export async function startJob(prep) {
  const t = prep.target;
  await keepBuriedRecord(t);
  const jobId = foundry.utils.randomID(12);
  const old = readState(t);
  // 2026-12-08: an earlier upscale still on the map: the new job takes over its result and original (map-chain upscaleKeep),
  // so the next "Use" and Restore go back to the picture before the FIRST upscale, never to the earlier result
  const keep = old ? upscaleKeep(old, { current: sourceOf(t), ...(await chainFor(t, old)) }) : null;
  const st = {
    ...newJobState({
      jobId, levelId: t.levelId ?? "", field: t.field, typeKey: t.typeKey, src: prep.src, plan: prep.plan, cfg: prep.cfg,
      opts: prep.opts, prompt: prep.prompt, dir: `${upscaleDir(t)}/${jobId}`, extra: prep.extra
    }),
    ...(keep ? { original: keep.original, priorResult: keep.result } : {})
  };
  await updateState(t, () => null);
  const next = await updateState(t, () => st);
  await writeJobMarker(t, st);
  // D191 + D210: the replaced job can never be resumed (no record points at it): its tiles are emptied
  if (old?.jobId && old.jobId !== st.jobId) clearAbandonedTiles(old).catch((e) => console.warn(`${MODULE_ID} | upscale: clearing old tiles`, e));
  return next;
}

/** Batch zakończony (albo go nie ma): kafle „w batchu” bez wyniku wolno wysłać ponownie. */
export function batchFinished(st) {
  if (!st?.batchId) return true;
  const rec = getBatch(st.batchId);
  return !rec || !isActive(rec);
}

export const planOf = (st) => planUpscale({ srcW: st.srcW, srcH: st.srcH, R: st.R, opts: st.opts, engine: engineOf(st), whole: !!st.whole });

/** Konfiguracja żądania zadania (te same dostawca / model / jakość / rozmiar co przy starcie). */
const jobConfig = (t, st) => requestOf(t)(st.typeKey || t.typeKey, settingsOf(t), {
  provider: st.provider, model: st.model, quality: st.quality, imageSize: st.imageSize, ...(st.hff != null ? { hff: st.hff } : {}),
  ...(st.whole ? { aspect: st.srcW / st.srcH } : {})
}).cfg;

/** Worker size of one request: the square R, or (a whole-picture job) the request's own width × height. */
const sendSize = (st, cfg) => (st.whole ? { R: st.R, RW: cfg.width, RH: cfg.height } : { R: st.R });

/**
 * D222: co kosztuje dokończenie zapisanego zadania `st` tak, jak „Kontynuuj” w oknie (jego własny silnik): kafle do
 * zrobienia, cena (Teraz), czy jego batch jeszcze trwa. Dla potoku, który pyta przed zastąpieniem opłaconych kafli.
 * @returns {{todo:number, price:number, batchBusy:boolean}|null}  null = nie da się oszacować
 */
export function resumeInfo(t, st = readState(t)) {
  if (!st?.jobId) return null;
  try {
    const busy = !batchFinished(st);
    const todo = todoTiles(st, { includeBatch: !busy }).length;
    const price = costEstimate(todo, perTileEstimate(jobConfig(t, st), st.opts, "fast")).total;
    return Number.isFinite(price) ? { todo, price, batchBusy: busy } : null;
  } catch (e) {
    console.warn(`${MODULE_ID} | upscale: resume estimate`, e);
    return null;
  }
}

// ---------- kafle Teraz ----------

const kindLabel = (k) => (k === "upscale" ? "Upscale" : k[0].toUpperCase() + k.slice(1));
const tileDoc = (t, tile, k = "upscale") => ({ name: `${kindLabel(k)}: ${t.name} ${tile.name}`, uuid: t.doc.uuid, documentName: t.doc.documentName, type: k });
const metaFor = (t, tile, k = "upscale") => ({ system: MODULE_ID, docType: k, name: `${k}-${slug(t.name, "image")}-${tile.name}`, typeKey: t.typeKey, description: "" });

/** Pliki już w folderze zadania (po przerwanym biegu: zapisany, ale stan nie zdążył się zmienić). */
async function filesInDir(dir) {
  try {
    const FP = foundry.applications.apps.FilePicker.implementation;
    const res = await FP.browse("data", dir);
    const map = new Map();
    for (const f of res?.files ?? []) {
      const name = decodeURIComponent(String(f).split("/").pop() ?? "").replace(/\.[^.]*$/, "");
      map.set(name, decodeURIComponent(String(f)));
    }
    return map;
  } catch { return new Map(); }
}

/** Zmiana stanu tylko, gdy to nadal zadanie `jobId` (D215: zadanie porzucone / zastąpione w innej karcie nie pisze do nowego). */
const onJob = (jobId, fn) => (s) => (s?.jobId === jobId ? fn(s) : undefined);
/** D215: stan celu nie jest już tym zadaniem (porzucone, zastąpione: w innym oknie, karcie albo przez innego MG). */
const abandoned = (t, st) => readState(t)?.jobId !== st.jobId;

/**
 * Koniec biegu. Zadanie porzucone w trakcie: kafle zapisane przez ten bieg po porzuceniu też idą na nagrobki
 * (D215; porzucający wyczyścił to, co było wtedy na dysku), bieg kończy się błędem `abandoned` (bez sklejania).
 */
async function finishRun(t, st, res) {
  if (!abandoned(t, st)) return res;
  await clearAbandonedTiles(st).catch((e) => console.warn(`${MODULE_ID} | upscale: clearing tiles of a dropped job`, e));
  return { ...res, state: readState(t), stopped: res.stopped ?? Object.assign(new Error(L("AIIMG.Upscale.ErrAbandoned")), { code: "abandoned" }) };
}

/** Błąd, po którym nie ma sensu wysyłać dalszych kafli (brak klucza, limit, pusty prompt). */
const stopsRun = (e) => !!(e?.aiimgLimit || e?.stop || ["no-key", "empty-prompt", "bad-refs", "versions", "steppeDown", "gpuLost", "runtimeBroken", "badModel", "needsDownload"].includes(e?.code));

/**
 * Wyślij kafle do zrobienia (Teraz). Każdy kafel = jedno executeGeneration (rezerwacja budżetu, limity, log z
 * `caller: "upscale"`, koszt), zapis bajtów dostawcy pod `<dir>/<t-RR-CC>.<ext>` od razu (wznawianie po błędzie lub
 * przeładowaniu nie płaci drugi raz).
 * @returns {Promise<{state, stopped:Error|null, cancelled:boolean}>}
 */
export async function runTiles(t, { signal, onProgress, onStage, noDownload = false, concurrency = TILE_CONCURRENCY } = {}) {
  let st = readState(t);
  if (!st) throw new Error(L("AIIMG.Upscale.ErrNoJob"));
  const plan = planOf(st);
  if (plan.tiles.length !== st.status.length) throw new Error(L("AIIMG.Upscale.ErrNoJob"));
  await rpc("load", { url: fileUrl(st.src) });
  // zapisane wcześniej pliki (bieg przerwany po zapisie) = gotowe, bez nowego zapytania
  const existing = await filesInDir(st.dir);
  for (const tile of plan.tiles) {
    if (st.status[tile.idx] !== TILE_STATUS.done && existing.has(tile.name)) {
      const n = await updateState(t, onJob(st.jobId, (s) => withTile(s, tile.idx, TILE_STATUS.done, { path: existing.get(tile.name) })));
      if (n?.jobId === st.jobId) st = n;
    }
  }
  const todo = todoTiles(st, { includeBatch: batchFinished(st) });
  const cfg = jobConfig(t, st);
  if (cfg.provider === STEPPE) return runSteppeTiles(t, st, plan, todo, cfg, { signal, onProgress, onStage, noDownload });
  if (cfg.provider === RUNWARE) return runRunwareTiles(t, st, plan, todo, cfg, { signal, onProgress, concurrency });
  const prompt = promptOf(cfg, st.opts);
  const run = { stopped: null };
  onProgress?.(st, null);
  let next = 0;
  const one = async (idx) => {
    const tile = plan.tiles[idx];
    const { send, context } = await rpc("tile", { url: fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, ...sendSize(st, cfg), context: st.opts.context });
    if (signal?.aborted || run.stopped) return;
    let res;
    try {
      res = await (upscaleTestHooks.execute ?? executeGeneration)({
        doc: tileDoc(t, tile, jobKind(st)), description: "", key: st.typeKey || t.typeKey, cfg, prompt, meta: metaFor(t, tile, jobKind(st)), count: 1,
        extraRefs: context ? [context] : [], signal, runKind: "fast", caller: jobKind(st), editImage: send,
        resume: false   // the tile is written to the job's folder right below
      });
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) return;
      if (stopsRun(e)) { run.stopped = e; return; }
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.failed, { error: redact(e?.message ?? String(e), 300) })));
      onProgress?.(readState(t), idx);
      return;
    }
    const c = res.candidates[0];
    try {
      const { path, stats } = await saveImageBlobEx(c.blob, { dir: st.dir, name: tile.name, passthrough: true, exactName: true, ifExists: "reuse" });
      if (c.logId) await updateCall(c.logId, { ...statsPatch(stats), resultPath: path }).catch(() => {});
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.done, { path, cost: res.cost })));
    } catch (e) {
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.failed, { error: redact(`Could not save the tile: ${e?.message ?? e}`, 300), cost: res.cost })));
    }
    onProgress?.(readState(t), idx);
  };
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, async () => {
    while (next < todo.length && !signal?.aborted && !run.stopped && !abandoned(t, st)) await one(todo[next++]);
  });
  await Promise.all(lanes);
  return finishRun(t, st, { state: readState(t), stopped: run.stopped, cancelled: !!signal?.aborted });
}

/**
 * Steppe (P21: w tej przeglądarce, WebGPU): modele ładowane raz na bieg (openSteppe), potem kafle po kolei: każdy kafel
 * planu dopełniony do kafla modelu (256 px źródła przy ×2, 128 przy ×3/×4; powtórzenie ostatniego wiersza / kolumny),
 * ×2 / ×4, PNG zapisany od razu (wznawianie). Darmowe: bez budżetu i limitów; w dzienniku wywołań jeden wiersz na bieg
 * (2026-12-06: koszt 0, costKind "free", logSteppeRun). Przeglądarka bez WebGPU /
 * bez modelu = cały bieg staje (`stopped`, kod steppeDown); błąd jednego kafla = kafel „błąd”; utrata urządzenia GPU
 * zatrzymuje bieg. Jeden model naraz w stronie (openSteppe czeka na slot modeli gpu-hold.mjs, który też pauzuje paralaksę
 * i bierze blokadę „moinen-gpu” między kartami); na końcu sesje są zwalniane (pamięć GPU wraca do Foundry). `noDownload`: potok nigdy nie pobiera modelu z internetu.
 */
async function runSteppeTiles(t, st0, plan, todo, cfg, { signal, onProgress, onStage, noDownload = false } = {}) {
  const st = st0;   // this job (src, dir, jobId); the record may move on to another job meanwhile (D215)
  const run = { stopped: null, ms: [], t0: null, tileError: "" };
  const stop = (msg, code) => ({ state: st, stopped: Object.assign(new Error(msg), { code }), cancelled: false, ms: [] });
  // a job planned for the old ComfyUI engine (2048 px tiles) cannot be finished here: start again
  if (!browserJob(st)) return stop(L("AIIMG.Steppe.Why.oldJob"), "steppeDown");
  onProgress?.(st, null);
  const ready = await steppeReady({ fresh: true, noDownload });
  if (!ready.ok) return stop(steppeProblemText(ready), "steppeDown");
  const W = await import("./steppe-web.mjs");
  const S = steppeTile(st.opts?.scale ?? st.scale);
  try {
    await (async () => {
      let eng;
      run.t0 = performance.now();
      try { eng = await W.openSteppe({ signal, noDownload, onStage }); }
      catch (e) {
        if (e?.name === "AbortError" || signal?.aborted) return;
        run.stopped = Object.assign(e, { code: e?.code === "needsDownload" ? "needsDownload" : e?.code ?? "steppeDown" });
        if (run.stopped.code === "needsDownload") run.t0 = null;   // the model never ran: no log row (as a call never sent)
        return;
      }
      onStage?.("infer");
      try {
        for (const idx of todo) {
          if (signal?.aborted || run.stopped || abandoned(t, st0)) break;
          const tile = plan.tiles[idx];
          try {
            const { send } = await rpc("tile", { url: fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, pad: S });
            const px = await W.blobToRgba(send);
            if (px.w !== S || px.h !== S) throw new Error(`tile ${idx + 1}: ${px.w}x${px.h}, expected ${S}x${S}`);
            const r = await eng.tile({ rgba: px.rgba, size: S }, { passes: plan.passes, hff: cfg.hff, seed: idx + 1, signal });
            run.ms.push(Math.round(r.ms));
            const blob = await rpc("png", { rgba: r.rgba, w: r.w, h: r.h });
            const { path } = await saveImageBlobEx(blob, { dir: st.dir, name: tile.name, passthrough: true, exactName: true, ifExists: "reuse" });
            await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.done, { path })));
          } catch (e) {
            if (e?.name === "AbortError" || signal?.aborted) break;
            if (stopsRun(e)) { run.stopped = e; break; }
            run.tileError ||= e?.message ?? String(e);
            await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.failed, { error: redact(e?.message ?? String(e), 300) })));
          }
          onProgress?.(readState(t), idx);
        }
      } finally { await eng.close(); }
    })();
  } catch (e) {
    if (!(e?.name === "AbortError" || signal?.aborted)) run.stopped = e;
  }
  if (run.ms.length) console.info(`${MODULE_ID} | steppe tiles`, { n: run.ms.length, ms: run.ms, passes: plan.passes, tile: S });
  logSteppeRun(t, st, plan, todo, run, !!signal?.aborted);
  return finishRun(t, st0, { state: readState(t), stopped: run.stopped, cancelled: !!signal?.aborted, ms: run.ms });
}

/**
 * 2026-12-06 (owner): one call-log row per Steppe run that reached the model (call-log logFreeRun: cost 0, costKind "free"):
 * "ok" when it saved tiles, else "cancelled" / "error" (as a paid call once sent). Never throws, never awaited.
 */
function logSteppeRun(t, st, plan, todo, run, cancelled) {
  if (run.t0 == null) return;
  const done = run.ms.length;
  const status = done ? "ok" : cancelled ? "cancelled" : "error";
  const error = status === "error" ? run.stopped?.message ?? run.tileError ?? "" : done && run.stopped ? run.stopped.message : "";
  try {
    logFreeRun({
      kind: "upscale", model: STEPPE_MODEL, route: `${done}/${todo.length} tiles ×${st.opts?.scale ?? st.scale}`, status, error,
      durationMs: performance.now() - run.t0, size: plan.out ? `${plan.out.width}x${plan.out.height}` : undefined,
      docUuid: t.doc?.uuid, docName: t.doc?.name ?? t.name, typeKey: st.typeKey || t.typeKey, target: t.kind, caller: "upscale"
    })?.catch?.(() => {});
  } catch (e) { console.warn(`${MODULE_ID} | steppe: call log`, e); }
}

/**
 * Runware (2026-12-06): each tile at its own resolution (native tile, no padding) as one paid `upscale` task through
 * runware-client.mjs (key, limits, call log with caller "upscale", cost), the result saved at once under
 * `<dir>/<t-RR-CC>.<ext>` (a resume never pays twice). A refused key / no credit stops the run; any other error marks
 * the tile failed. Two tiles at a time (Runware recommends 2-4 concurrent requests).
 */
async function runRunwareTiles(t, st, plan, todo, cfg, { signal, onProgress, concurrency = TILE_CONCURRENCY } = {}) {
  const run = { stopped: null };
  onProgress?.(st, null);
  let next = 0;
  const factor = st.opts?.scale ?? st.scale;
  const one = async (idx) => {
    const tile = plan.tiles[idx];
    const { send, w, h } = await rpc("tile", { url: fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, pad: 1 });
    if (signal?.aborted || run.stopped) return;
    let res;
    try {
      res = await runwareTask({
        tool: "upscale", model: cfg.model, image: send, factor, size: { w, h },
        estimate: estimateTask("upscale", { model: cfg.model, w, h, factor }).usd,
        signal, caller: "upscale", docName: tileDoc(t, tile).name, docUuid: t.doc?.uuid, typeKey: st.typeKey || t.typeKey,
        resume: false
      });
    } catch (e) {
      if (e?.name === "AbortError" || signal?.aborted) return;
      if (stopsRun(e)) { run.stopped = e; return; }
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.failed, { error: redact(e?.message ?? String(e), 300) })));
      onProgress?.(readState(t), idx);
      return;
    }
    try {
      const { path } = await saveImageBlobEx(res.blob, { dir: st.dir, name: tile.name, passthrough: true, exactName: true, ifExists: "reuse" });
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.done, { path, cost: res.cost })));
    } catch (e) {
      await updateState(t, onJob(st.jobId, (s) => withTile(s, idx, TILE_STATUS.failed, { error: redact(`Could not save the tile: ${e?.message ?? e}`, 300), cost: res.cost })));
    }
    onProgress?.(readState(t), idx);
  };
  const lanes = Array.from({ length: Math.max(1, Math.min(concurrency, todo.length)) }, async () => {
    while (next < todo.length && !signal?.aborted && !run.stopped && !abandoned(t, st)) await one(todo[next++]);
  });
  await Promise.all(lanes);
  return finishRun(t, st, { state: readState(t), stopped: run.stopped, cancelled: !!signal?.aborted });
}

// ---------- Batch ----------

/**
 * Wyślij kafle do zrobienia jako jeden batch (OpenAI 2.5 / Gemini; pół ceny, do 24 h). Elementy w tym samym kształcie
 * co api.submitImageBatch (meta.apply = obsługa wyników upscale'u: plik zapisany pod `saveTo`, potem
 * applyUpscaleBatchItem), ale z promptem z zakładki Upscale (submitImageBatch wziąłby szablon zakładki Obraz).
 */
export async function submitUpscaleBatch(t) {
  const st = readState(t);
  if (!st) throw new Error(L("AIIMG.Upscale.ErrNoJob"));
  if (st.provider === STEPPE || !providers.supportsBatchFor(st.provider, st.model)) throw new Error(L("AIIMG.Upscale.ErrNoBatch"));
  if (!batchApplyHandler(UPSCALE_APPLY_ID)) throw new Error(`No batch handler "${UPSCALE_APPLY_ID}".`);
  const plan = planOf(st);
  await rpc("load", { url: fileUrl(st.src) });
  const todo = todoTiles(st, { includeBatch: batchFinished(st) });
  if (!todo.length) return null;
  const cfg = jobConfig(t, st);
  const prompt = promptOf(cfg, st.opts);
  const typeKey = st.typeKey || t.typeKey;
  // map variants: the type's own references (style pictures) go with every tile, after the tile and the context
  const own = cfg.refs?.length ? await loadRefs(cfg.refs) : [];
  const items = [];
  for (const idx of todo) {
    const tile = plan.tiles[idx];
    const { send, context } = await rpc("tile", { url: fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, ...sendSize(st, cfg), context: st.opts.context });
    items.push({
      id: `${st.jobId}-${idx}`, prompt, refs: [send, ...(context ? [context] : []), ...own],
      width: cfg.width, height: cfg.height, quality: cfg.quality, transparent: false, imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel,
      target: {},
      meta: {
        typeKey, name: tile.name, description: "", apply: UPSCALE_APPLY_ID, caller: jobKind(st),
        saveTo: { dir: st.dir, name: tile.name },
        payload: { uuid: t.doc.uuid, flag: t.flag, jobId: st.jobId, idx }
      }
    });
  }
  const rec = await submitBatch({ provider: cfg.provider, model: cfg.model, items });
  await updateState(t, (s) => {
    let n = { ...s, batchId: rec.id };
    for (const idx of todo) n = withTile(n, idx, TILE_STATUS.batch);
    return n;
  });
  return rec;
}

/** Wynik batcha (rejestrowane przy każdym starcie, MG): kafel gotowy; komplet = powiadomienie. */
export async function applyUpscaleBatchItem({ path, payload, cost }) {
  const doc = payload?.uuid ? await fromUuid(payload.uuid) : game.scenes.get(payload?.sceneId);
  if (!doc) throw Object.assign(new Error(`Document ${payload?.uuid ?? payload?.sceneId} not found.`), { permanent: true });
  const t = { ...targetFor(doc), flag: payload.flag ?? UPSCALE_FLAG };
  const st = readState(t);
  if (!st || st.jobId !== payload.jobId) throw Object.assign(new Error("The upscale job of this tile was replaced."), { permanent: true, userMessage: L("AIIMG.Upscale.ErrJobReplaced") });
  const after = await updateState(t, (s) => (s?.jobId === payload.jobId ? withTile(s, payload.idx, TILE_STATUS.done, { path, cost }) : undefined));
  // map variants: their own text ("the variant can be finished in the Variants window")
  const ready = jobKind(after) === "variant" ? "AIIMG.Variant.BatchReady" : "AIIMG.Upscale.BatchReady";
  if (jobProgress(after).complete) ui.notifications.info(F(ready, { name: foundry.utils.escapeHTML(doc.name ?? t.name ?? "") }), { permanent: true });
  Hooks.callAll("moinensAiGen.upscaleUpdate", doc);
}

// ---------- składanie, zapis, obraz ----------

/**
 * Złóż gotowe kafle w workerze (główny wątek wolny), zapisz WebP w folderze celu, zapamiętaj w stanie.
 * @returns {Promise<{path, width, height, ms, memory, shifts, locks, bytes}>}
 */
export async function stitchJob(t, { onProgress, opts: over, name = "" } = {}) {
  const st = readState(t);
  if (!st) throw new Error(L("AIIMG.Upscale.ErrNoJob"));
  if (!jobProgress(st).complete) throw new Error(L("AIIMG.Upscale.ErrNotReady"));
  if (st.tilesCleared) throw new Error(L("AIIMG.Upscale.ErrTilesCleared"));
  const plan = planOf(st);
  await rpc("load", { url: fileUrl(st.src) });
  const o = { ...st.opts, ...(over ?? {}) };
  const slim = { tiles: plan.tiles, colSpans: plan.colSpans, rowSpans: plan.rowSpans, out: plan.out, gx: plan.gx };
  const r = await rpc("stitch", {
    url: fileUrl(st.src), plan: slim, urls: st.paths.map(fileUrl),
    // `o.stitch` (map variants): their own stitch options (stretch, lockGlobal, alignNorm…; upscale-worker stitch)
    // encoded once in the worker (no PNG in between) at the big-file quality (optimize.mjs BIG_QUALITY), whatever its size
    opts: { lock: o.lock, align: o.align, hard: !!o.hard, format: "image/webp", quality: BIG_QUALITY, pad: stitchPad(st, jobPad), ...(o.stitch ?? {}) }
  }, { onProgress });
  const { path } = await saveImageBlobEx(r.blob, { dir: upscaleDir(t), name: name || resultName(st.src, st.scale, st.jobId), passthrough: true });
  await updateState(t, (s) => (s?.jobId === st.jobId ? { ...s, result: path, stitched: { ms: r.ms.total, w: r.width, h: r.height, bytes: r.blob.size } } : undefined));
  return { path, width: r.width, height: r.height, ms: r.ms, memory: r.memory, shifts: r.shifts, locks: r.locks, bytes: r.blob.size, alpha: r.alpha, fit: r.fit ?? null };
}

/** Wynik jako obraz celu (wymiary sceny / tokenu / kafelka i siatka bez zmian: ten sam kształt, więcej pikseli). */
export async function useResult(t) {
  const st = readState(t);
  if (!st?.result) throw new Error(L("AIIMG.Upscale.ErrNotReady"));
  const current = sourceOf(t);
  // 2026-12-08: the result is a bigger copy of the picture the job was made from; the map changed since (flatten, sketch, a map
  // variant, a picture set by hand, Restore) = it would replace that change with an older picture: refused (every caller: the
  // window, API, batch finish, the plan runner). Variants: map-chain staleSource too (variant-flow finishVariant).
  const stale = staleSource(st.src, upscaleSource(st, current));
  if (stale) throw Object.assign(new Error(L("AIIMG.Upscale.ErrSourceChanged")), { code: stale });
  // the picture this result replaces: the kept original while an upscale (this job's result or the earlier one it took over,
  // or a map variant of it) is still on show (as sketch's `previous`), else the picture on show
  const original = upscaleKeep(st, { current, ...(await chainFor(t, st)) })?.original ?? current;
  // 2026-12-04 (scene/scene-map.mjs): the same framing, so the old map's depth (and Map Parallax's per-map values) go to the
  // new picture before it is set; a map without depth gets one afterwards when the type has depth on (never downloads)
  const SM = t.kind === "scene" ? await import("../scene/scene-map.mjs") : null;
  if (SM) await SM.carryMapDepth({ scene: t.doc, levelId: t.levelId, from: current, to: st.result, kind: "upscale" });
  await setSource(t, st.result);
  const next = await updateState(t, (s) => ({ ...s, original, applied: true, priorResult: "" }));
  // D190: the GM took the result: the job is finished, its tiles are emptied (no re-stitch from now on)
  await clearTilesOf(t).catch((e) => console.warn(`${MODULE_ID} | upscale: clearing tiles`, e));
  if (SM) SM.ensureMapDepth({ scene: t.doc, levelId: t.levelId });
  return readState(t) ?? next;
}

/** Turns the restore rule's refusal code into the thrown Error (its message localised). */
const onTopError = (code) => Object.assign(new Error(L(`AIIMG.Upscale.Err${code[0].toUpperCase()}${code.slice(1)}`)), { code });

/** The records restoreDecision reads for target `t` (a scene level: every map tool's; anything else: the upscale's own). */
const chainFor = async (t, st) => (t.kind === "scene" ? readChain(t.doc, t.levelId, { upscale: st }) : { upscale: st });

/**
 * One upscale record per target: while the used result lies under another tool's (a flattening of it, a sketch painted over
 * it) a new job or a dropped one would forget it (scene/map-chain.mjs buriedBy): refused, that tool's Restore first.
 */
async function keepBuriedRecord(t, st = readState(t)) {
  if (!upscalePicture(st)) return;
  const b = buriedBy("upscale", { current: sourceOf(t), ...(await chainFor(t, st)) });
  if (b) throw onTopError(b);
}

/**
 * Restore the original. The one Restore rule of every map tool (scene/map-chain.mjs restoreDecision): the original comes back
 * only while the result (or a map variant of it) is on show; another tool's result over it (a flattening of the upscale, a sketch
 * painted over it) is refused (Error {code} flattenOnTop | sketchOnTop, the record stays: that tool's Restore first); a picture
 * set since is left alone. @returns {Promise<object>} the state, + `bgRestored` (the original is on show again)
 */
export async function restoreOriginal(t) {
  if (!readState(t)?.original) return readState(t);
  // a scene's map: the history names the pictures while the upscale record still says what they are (map-chain settleHistory)
  if (t.kind === "scene") await settleHistory(t.doc);
  const st = readState(t);
  if (!st?.original) return st;
  const current = sourceOf(t);
  const how = restoreDecision("upscale", { current, ...(await chainFor(t, st)) });
  if (how.refuse) throw onTopError(how.refuse);
  const bgRestored = how.bg === "original";
  if (bgRestored) {
    if (t.kind === "scene") await (await import("../scene/scene-map.mjs")).carryMapDepth({ scene: t.doc, levelId: t.levelId, from: current, to: st.original, kind: "restore" });
    await setSource(t, st.original);
  }
  const next = await updateState(t, (s) => ({ ...s, applied: false, priorResult: "" }));
  return next && { ...next, bgRestored };
}

/**
 * Porzuć zadanie (stan usunięty). D191 + D210 (decyzja właściciela 2026-12-01): porzucone zadanie, sklejone czy
 * niezakończone, nie może już być wznowione — najpierw znika stan, potem kafle idą na nagrobki (chyba że inny dokument
 * tego świata wskazuje to samo zadanie). Wynik (WebP) zostaje zawsze.
 */
export async function discardJob(t) {
  const st = readState(t);
  await keepBuriedRecord(t, st);
  // 2026-12-08: an upscale still on the map (a used result, or the earlier one this job took over) keeps its original: the
  // job goes, a record of only that result + original stays (upscale-core keptRecord), so Restore still works
  const keep = st ? upscaleKeep(st, { current: sourceOf(t), ...(await chainFor(t, st)) }) : null;
  await updateState(t, () => null);
  const next = keep ? await updateState(t, () => keptRecord(st, keep)) : readState(t);
  await clearAbandonedTiles(st).catch((e) => console.warn(`${MODULE_ID} | upscale: clearing tiles`, e));
  return next;
}

// ---------- sprzątanie kafli (D190-D194; czysta logika: upscale-core.mjs) ----------

const UPSCALE_ROOT = `${DATA_ROOT}/upscale/`;

/**
 * Zastąp nagrobkami pliki kafli (`t-RR-CC.<ext>`) folderu zadania `dir`. Tylko gdy wynik `result` jest na serwerze
 * (HEAD: większy niż nagrobek) — inaczej nic (kafle to jedyna droga do wyniku bez płacenia ponownie).
 * @returns {Promise<{ok:boolean, cleared:number, bytes:number, reason?:string}>}
 */
export async function clearJobTiles(dir, result) {
  const d = String(dir ?? "").replace(/\/+$/, "");
  if (!isJobDir(d)) return { ok: false, cleared: 0, bytes: 0, reason: "not-a-job-folder" };
  if (!game.user?.isGM) return { ok: false, cleared: 0, bytes: 0, reason: "not-gm" };
  const rb = result ? await fileBytes(result) : null;
  if (!(rb > TOMB_MAX_BYTES)) return { ok: false, cleared: 0, bytes: 0, reason: "no-result" };
  return tombstoneTiles(d, "finished");
}

/** Folder zadania: `ai-image-gen/upscale/<cel>/<jobId>` (bez „..”). */
const isJobDir = (d) => d.startsWith(UPSCALE_ROOT) && !d.includes("..") && JOB_DIR_RE.test(d.split("/").pop() ?? "");

/** Nagrobki dla plików kafli folderu zadania `d` (już opróżnione pomijane; inne pliki, w tym `job.json`, nietknięte). */
async function tombstoneTiles(d, why) {
  const files = [...(await filesInDir(d)).values()].map((f) => f.replace(/^\/+/, ""));
  const sizes = new Map();
  for (const f of files) if (TILE_FILE_RE.test(f.split("/").pop() ?? "")) sizes.set(f, await fileBytes(f));
  let cleared = 0, bytes = 0;
  for (const f of tilesToClear(files, sizes)) {
    await tombstoneFile(f);
    cleared++; bytes += sizes.get(f) ?? 0;
  }
  if (cleared) console.info(`${MODULE_ID} | upscale: ${cleared} tile file(s) of a ${why} job emptied (${(bytes / 1048576).toFixed(1)} MB)`, d);
  return { ok: true, cleared, bytes };
}

/**
 * D210: kafle porzuconego zadania (stan `st` już usunięty albo zastąpiony) na nagrobki — sklejonego czy nie, bez
 * sprawdzania wyniku: żaden stan go nie wznowi. Nie, gdy inny dokument tego świata nadal wskazuje to zadanie
 * (np. zduplikowany aktor z tą samą flagą) albo folder nie jest folderem tego zadania.
 */
export async function clearAbandonedTiles(st) {
  if (!st?.jobId || st.tilesCleared) return { ok: false, cleared: 0, bytes: 0, reason: "nothing" };
  const d = String(st.dir ?? "").replace(/\/+$/, "");
  if (!isJobDir(d) || d.split("/").pop() !== st.jobId) return { ok: false, cleared: 0, bytes: 0, reason: "not-a-job-folder" };
  if (!game.user?.isGM) return { ok: false, cleared: 0, bytes: 0, reason: "not-gm" };
  if (worldJobIds().has(st.jobId)) return { ok: false, cleared: 0, bytes: 0, reason: "still-recorded" };
  return tombstoneTiles(d, "dropped");
}

/** D211: znacznik folderu zadania (świat + jobId). Błąd nie zatrzymuje zadania: bez znacznika sprzątanie w tle go nie ruszy. */
async function writeJobMarker(t, st) {
  const world = game.world?.id;
  if (!world || !st?.dir) return false;
  try {
    await ensureDir(st.dir);
    const body = JSON.stringify(jobMarker({ jobId: st.jobId, world, uuid: t.doc?.uuid ?? "", flag: t.flag, createdAt: st.createdAt }));
    await uploadOrThrow(st.dir, new File([body], JOB_MARKER, { type: "application/json" }));
    return true;
  } catch (e) {
    console.warn(`${MODULE_ID} | upscale: job marker not written (this job's tiles are then never swept in the background)`, e);
    return false;
  }
}

/** Znacznik folderu: obiekt, `undefined` = brak pliku (zadanie sprzed D211), `null` = nieczytelny / folder nie do przejrzenia. */
async function readJobMarker(dir) {
  let res;
  try { res = await foundry.applications.apps.FilePicker.implementation.browse("data", dir); } catch { return null; }
  const f = (res?.files ?? []).map((x) => { try { return decodeURIComponent(String(x)); } catch { return String(x); } })
    .find((x) => x.split("/").pop() === JOB_MARKER);
  if (!f) return undefined;
  try {
    const r = await fetch(foundry.utils.getRoute(f.replace(/^\/+/, "")), { cache: "no-store" });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

/** D213: zadania, do których folderu batch tego świata może jeszcze zapisać kafel (aktywny albo czeka na „Ponów zapis”). */
export const batchBusyJobIds = () => busyJobIds(listBatches(), (r) => !TERMINAL.includes(r.status) || holdsRetry(r));

/** Wyczyść kafle bieżącego zadania celu, jeśli jest zakończone; zapamiętaj to w stanie (koniec ponownego sklejania). */
export async function clearTilesOf(t) {
  const st = readState(t);
  if (!canClearTiles(st)) return { ok: false, cleared: 0, bytes: 0, reason: "not-finished" };
  const r = await clearJobTiles(st.dir, st.result);
  if (r.ok) await updateState(t, (s) => (s?.jobId === st.jobId && !s.tilesCleared ? withTilesCleared(s) : undefined));
  return r;
}

/**
 * jobId wszystkich stanów upscale w świecie: sceny, ich tokeny (i delty aktorów niepowiązanych tokenów z ich
 * przedmiotami) i kafelki, aktorzy z posiadanymi przedmiotami, przedmioty, makra (D212).
 */
export function worldJobIds() {
  const ids = new Set();
  const add = (doc) => { for (const id of upscaleJobIdsOf(doc?.flags?.[MODULE_ID])) ids.add(id); };
  const withItems = (a) => { add(a); for (const i of a?.items ?? []) add(i); };
  for (const s of game.scenes ?? []) {
    add(s);
    for (const d of s.tokens ?? []) { add(d); if (d.delta) withItems(d.delta); }
    for (const d of s.tiles ?? []) add(d);
  }
  for (const a of game.actors ?? []) withItems(a);
  for (const c of [game.items, game.macros]) for (const d of c ?? []) add(d);
  return ids;
}

const swept = new Set();
/**
 * D192 + D214: sprzątanie przy otwarciu okna / kroku potoku dla celu. (1) Bieżące zadanie celu zastosowane („Użyj”) i
 * jeszcze z kaflami (zadania sprzed D190) → clearTilesOf. (2) Foldery zadań w folderze upscale celu, których żaden
 * stan w świecie nie wskazuje i do których żaden batch nie może już pisać: ze znacznikiem TEGO świata → nagrobki
 * (porzucone, zastąpione, dokument usunięty; także niezakończone); bez znacznika (sprzed D211) → tylko gdy jest wynik.
 * Obcy / nieczytelny znacznik → nic. Przed każdym folderem stany sprawdzane jeszcze raz. Raz na folder na wczytanie
 * strony; tylko MG; błędy w konsoli.
 */
export function sweepTiles(t) {
  if (!game.user?.isGM) return null;
  const root = upscaleDir(t);
  const key = `${root}|${t.flag}`;
  if (swept.has(key)) return null;
  swept.add(key);
  return (async () => {
    const st = readState(t);
    if (st?.applied && canClearTiles(st)) await clearTilesOf(t);
    const FP = foundry.applications.apps.FilePicker.implementation;
    let res;
    try { res = await FP.browse("data", root); } catch { return; }   // no folder yet
    const dec = (p) => { try { return decodeURIComponent(String(p)); } catch { return String(p); } };
    const dirs = (res?.dirs ?? []).map(dec), files = (res?.files ?? []).map(dec);
    const keep = worldJobIds();
    const markers = new Map();
    for (const d of dirs) {
      const id = d.replace(/\/+$/, "").split("/").pop() ?? "";
      if (JOB_DIR_RE.test(id) && !keep.has(id)) markers.set(id, await readJobMarker(d));
    }
    const jobs = sweepJobDirs({ dirs, files, keep, markers, busy: batchBusyJobIds(), world: game.world?.id ?? "" });
    for (const j of jobs) {
      if (worldJobIds().has(j.jobId)) continue;   // a record for it appeared meanwhile (another page started / resumed it)
      if (j.why === "finished") await clearJobTiles(j.dir, j.result);
      else if (isJobDir(j.dir) && !batchBusyJobIds().has(j.jobId)) await tombstoneTiles(j.dir, "dropped");
    }
  })().catch((e) => console.warn(`${MODULE_ID} | upscale: tile clean-up`, e));
}
