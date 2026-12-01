// moinen-assets: one way to load big shared files (browser models, runtimes) for Moinen's Foundry v14 modules (downloads
// audit 2026-12-01, option A; owner D2: memory -> persistent hash-checked browser cache -> source, no server tier).
// Vendored byte-identical into each module's scripts/shared/assets/ by dev-shared/moinen-assets/sync.mjs; never edit a copy.
//
//   import { assets, openAssetsWindow, withGpu } from "./shared/assets/index.mjs";
//   const A = assets("my-module");                        // reads modules/my-module/assets.json when first needed
//   const files = await A.load("toonout", { onProgress, onStage, signal });   // Map(name -> Uint8Array)
//   await A.available("toonout");  await A.state("toonout");                  // {ok, from, missing, confirm} / {source, browser}
//   await A.load(id, { adopt: (name) => oldCacheResponse(name), onAdopted })   // take over an older cache, hash-checked
//   await withGpu(() => run(), { onWait });              // cross-tab GPU lock "moinen-gpu" (re-entrant in the page)
//   openAssetsWindow();                                  // the "Zasoby" window (GM)
// Load order, checks, locks: loader.mjs. Manifest and sources: manifest.mjs. Node CLI (verify / install / manifest on
// disk): dev-shared/moinen-assets/assets.mjs (not vendored).
//
// Several modules may carry copies: each registers in globalThis.MoinenAssets.copies when its file loads; the first call
// builds ONE page singleton (memory, cache, locks, GPU lock, counters) with the newest copy, and every module's handle
// lives on it. Importing this file in node does nothing Foundry-related.
import { VERSION } from "./version.mjs";
import { STAMP } from "./stamp.mjs";
import { createPage } from "./page.mjs";
import { foundryEnv } from "./foundry-io.mjs";
import { openAssetsApp, confirmDownload } from "./assets-app.mjs";
import { cmpVer, manifestProblems, assetProblems, sourceProblems, sourceUrl, isRemote, isDerived, blobsOf, assetBytes, cacheKey, indexKey, chunkPlan, CHUNK_MAX, CHUNK_SIZE, KINDS, LOADABLE } from "./manifest.mjs";
import { sha256hex, streamParts, createSha256 } from "./bytes.mjs";
import { GPU_LOCK, assetLock, createGpuLock, pageLocks, locksOf, withLock } from "./locks.mjs";
import { createStore, CACHE_NAME } from "./store.mjs";
import { createLoader, RETRY_MS, KEEP_MS } from "./loader.mjs";
import { t } from "./text.mjs";

export {
  VERSION, STAMP, createPage, cmpVer, manifestProblems, assetProblems, sourceProblems, sourceUrl, isRemote, isDerived, blobsOf, assetBytes, cacheKey,
  indexKey, chunkPlan, CHUNK_MAX, CHUNK_SIZE, KINDS, LOADABLE, sha256hex, streamParts, createSha256, GPU_LOCK, assetLock, createGpuLock, pageLocks, locksOf, withLock,
  createStore, CACHE_NAME, createLoader, RETRY_MS, KEEP_MS, t, confirmDownload
};

const REG = (globalThis.MoinenAssets ??= { copies: [], page: null, chosen: null });
const BASE = new URL("./", import.meta.url).href;
if ( !REG.copies.some((c) => c.base === BASE) ) {
  REG.copies.push({ version: VERSION, stamp: STAMP, base: BASE, createPage, foundryEnv, openAssetsApp });
  if ( REG.chosen && REG.chosen.version !== VERSION ) console.warn(`moinen-assets | copy ${VERSION} loaded after ${REG.chosen.version} was chosen; used after a reload`);
}

/** The copy that builds the page: the newest version (ties: the first loaded). */
const chosen = () => (REG.chosen ??= [...REG.copies].sort((a, b) => cmpVer(b.version, a.version))[0]);

/** The page singleton (built on first use, after Foundry's init). */
export function page() {
  return (REG.page ??= chosen().createPage(chosen().foundryEnv()));
}

/** A module's handle (registers its manifest for the window). Call in init or later. */
export function assets(moduleId, opts = {}) {
  return page().module(moduleId, opts);
}

/** Run fn under the cross-tab GPU lock ("moinen-gpu"). */
export function withGpu(fn, opts = {}) {
  return page().gpu.run(fn, opts);
}

/** Open the "Zasoby" window (GM; null for anyone else). */
export function openAssetsWindow() {
  return chosen().openAssetsApp(page());
}

/** The page's counters (bytes by origin, rejected cache entries, retries, requests). */
export const assetStats = () => ({ ...page().stats });
