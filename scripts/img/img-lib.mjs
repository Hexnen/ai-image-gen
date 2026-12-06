// 2026-12-02 (map-parallax dedup): `api.imgLib`, a small VERSIONED public API over ai-gen's pure image code (PNG, the worker
// client, the 12-bit depth rounding of D230), so other modules use these instead of vendored copies. Pure: no Foundry, no
// DOM, no PIXI; works on the page, in a module worker and in Node.
//
//   const img = await game.modules.get("moinens-ai-gen").api.imgLib.load();   // on the page
//   const img = await import(api.imgLib.url);                                 // in a module worker: pass `url` to it
//   img.version                          IMG_LIB_VERSION (bumped on an incompatible change of anything below)
//   img.crc32 / deflateZlib / inflateZlib / encodePng / decodePng / pngInfo / PNG_FILTER     (img/png.mjs)
//   img.workerClient(url, opts)          the shared Worker plumbing (img/worker-client.mjs)
//   img.quantizeDepth16 / DEPTH_BITS / DEPTH_PNG_FILTER / encodeDepthPng16Samples           (depth/post.mjs, D230)
//   img.levelMap / reliefOf / floorFit / LEVEL_MIN_TILT     the relief of a depth map (depth/relief.mjs, 2026-12-06: a map
//                                        drawn from an oblique camera levelled; a map with no relief told apart). Added
//                                        members only: version stays 1 (a caller that needs them checks they are there).
export { crc32, deflateZlib, inflateZlib, encodePng, decodePng, pngInfo, PNG_FILTER } from "./png.mjs";
export { workerClient } from "./worker-client.mjs";
export { quantizeDepth16, DEPTH_BITS, DEPTH_PNG_FILTER, encodeDepthPng16Samples } from "../depth/post.mjs";
export { levelMap, reliefOf, floorFit, LEVEL_MIN_TILT } from "../depth/relief.mjs";

export const IMG_LIB_VERSION = 1;
export const version = IMG_LIB_VERSION;

/** The names this file exports for callers (checked by dev/test-img-lib.mjs). */
export const IMG_LIB_NAMES = Object.freeze([
  "version", "crc32", "deflateZlib", "inflateZlib", "encodePng", "decodePng", "pngInfo", "PNG_FILTER", "workerClient",
  "quantizeDepth16", "DEPTH_BITS", "DEPTH_PNG_FILTER", "encodeDepthPng16Samples",
  "levelMap", "reliefOf", "floorFit", "LEVEL_MIN_TILT"
]);

/** This file's URL (api.imgLib.url: what a module worker imports). */
export const IMG_LIB_URL = import.meta.url;
