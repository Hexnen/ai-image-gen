// 2026-12-02: loading ONE depth portrait (the picture + its conditioned depth map), shared by the sheet portraits
// (portrait.mjs) and every api.parallaxLib caller (Moinen's Hover Portraits), so the sizes, the worker conditioning and
// the missing-map report stay in one place.
import { loadPortrait, loadDepthConditioned } from "./parallax-load.mjs";
import { depthIndex } from "../depth/depth-index.mjs";

/** W6-T: longest side of the conditioned depth map (the depth is smooth). */
export const DEPTH_SIDE = 1024;

/**
 * Picture (≤ `side`, colour managed) and conditioned depth (≤ DEPTH_SIDE, decoded + conditioned in the depth worker:
 * no main-thread long task) of a depth info {image, depth, format, sidecar, rev}. `condition` = portraitCondition(view).
 * A 404 / 403 depth map is reported to the shared index (the lookup stops offering it). Rejects on any failure, with
 * the picture's bitmap closed.
 * @returns {Promise<{bitmap, w, h, natural, cond, depthSize: number[], depthFetchMs, workerMs, depthBytes}>}
 */
export async function loadPortraitAsset(info, { side, condition }) {
  const rev = info.rev || null;
  const [pr, dr] = await Promise.allSettled([
    loadPortrait(info.image, { maxSide: side, colorManaged: true, rev }),
    loadDepthConditioned({ path: info.depth, format: info.format, sidecar: info.sidecar, rev }, { maxSide: DEPTH_SIDE, condition, half: true })
  ]);
  if (pr.status === "rejected" || dr.status === "rejected") {
    if (pr.status === "fulfilled") pr.value.bitmap?.close?.();
    const e = dr.status === "rejected" ? dr.reason : pr.reason;
    if (dr.status === "rejected" && (dr.reason?.status === 404 || dr.reason?.status === 403)) depthIndex.reportMissing(info.image);
    throw e;
  }
  const p = pr.value, d = dr.value;
  return { bitmap: p.bitmap, w: p.w, h: p.h, natural: p.natural, cond: d.cond, depthSize: [d.w, d.h], depthFetchMs: d.fetchMs ?? null, workerMs: d.ms ?? null, depthBytes: d.bytes ?? null };
}
