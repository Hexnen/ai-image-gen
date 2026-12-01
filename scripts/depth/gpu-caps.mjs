// Owner D8 (2026-12-01): what this browser's WebGPU adapter can run, known before any settings window renders. The probe
// (engine.mjs probeWebGPU: adapter limits, shader-f16) is async; the Depth tab's context is built synchronously, so the
// GM's client probes once on "ready" and the tab reads the last answer here (null = not probed yet: BiRefNet lite stays
// hidden, the safe side). No download, no model, nothing for players.
let caps = null;

/** The last probe result ({ok, f16, maxStorageBuffers, ...}) or null. */
export const gpuCaps = () => caps;

/** Probe now (probe = engine.probeWebGPU or a test double) and remember the answer. Never throws. */
export async function refreshGpuCaps(probe) {
  try { caps = (await probe()) ?? null; } catch { caps = null; }
  return caps;
}

/** Tests only. */
export const _setGpuCaps = (c) => { caps = c; };
