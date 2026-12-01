// dev/test-render-race.mjs: the upscale flow as UpscaleApp imports it, with the image work replaced by a promise the
// test resolves (prepareUpscale) and the readiness / cost helpers made pure. Everything else is the real module.
export * from "../../../scripts/upscale/upscale-flow.mjs?real";

const ctl = (globalThis.__renderRace ??= {});
export function prepareUpscale(target, args) {
  ctl.prepareCalls = (ctl.prepareCalls ?? 0) + 1;
  return new Promise((resolve, reject) => { ctl.resolvePrepare = resolve; ctl.rejectPrepare = reject; });
}
export const readinessFor = () => ({ hasKey: true, canBatch: false, noBatchReason: "provider" });
export const estimateRun = () => ({ tiles: 1, perTile: 0, total: 0 });
export const settingsOf = () => ({ provider: "" });
export const steppeProblemText = () => "";
export const releaseWorker = () => {};
