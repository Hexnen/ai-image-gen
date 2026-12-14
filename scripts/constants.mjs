// Module id (settings namespace, templates path, API) — the module was called "AI Image Gen" with id "ai-image-gen".
export const MODULE_ID = "moinens-ai-gen";
// Old id: read-only source of the one-time settings copy (migrate-id.mjs) and the "both enabled" guard (module.mjs).
export const OLD_MODULE_ID = "ai-image-gen";
// Folder under Data/ for images, _log, _refs, _tests, _candidates. Deliberately the OLD name: existing documents' img paths
// point there, Foundry cannot move files, and the local-media-optimizer profile matches this prefix. Never derive it from MODULE_ID.
export const DATA_ROOT = "ai-image-gen";
export const PROVIDER_IDS = ["openai", "gemini", "openrouter"];
/** Batch results of a "Map from sketch" painting (registerBatchApply id: sketch-entry.mjs registers, sketch-flow.mjs sends). */
export const SKETCH_APPLY_ID = `${MODULE_ID}.sketch`;
/** Batch results of "Generuj scenę" (registerBatchApply id: scene-gen-entry.mjs registers, scene-gen.mjs sends). */
export const SCENE_GEN_APPLY_ID = `${MODULE_ID}.scene-gen`;
/** A scene's splash picture, batch or recovered (splash/splash.mjs). */
export const SPLASH_APPLY_ID = `${MODULE_ID}.splash`;
/** Paid "Now" pictures waiting on disk (batch/now-hold.mjs): the handlers that accept one later. */
export const NOW_APPLY_ID = `${MODULE_ID}.now-by-hand`;
export const CUTOUT_APPLY_ID = `${MODULE_ID}.cutout`;
export const CHARREF_APPLY_ID = `${MODULE_ID}.charref`;
// Hidden flags of the one-time copy from OLD_MODULE_ID (migrate-id.mjs): per GM browser (client) and per world.
export const MIGRATED_CLIENT = "migratedFromAiImageGen";
export const MIGRATED_WORLD = "migratedFromAiImageGenWorld";
// Bugfix H-15: a toast that must not vanish in 5 s (it holds Cofnij, a pick, a failure) still leaves after this long;
// everything in it stays in Pracownia (and its badge), so a stack of old toasts never covers the windows.
export const STICKY_TOAST_MS = 45_000;
/** Remove a "permanent" toast after STICKY_TOAST_MS (unless it is already gone). */
export function expireToast(n, ms = STICKY_TOAST_MS) {
  if (!n?.permanent) return n;
  setTimeout(() => { try { if (globalThis.ui?.notifications?.has?.(n) !== false) globalThis.ui?.notifications?.remove?.(n); } catch { /* gone */ } }, ms);
  return n;
}
