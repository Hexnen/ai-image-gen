// ONNX Runtime Web's WebGPU device, watched for a REAL loss (2026-12-03: one copy for every local model engine; before,
// cutout/toonout-run.mjs and upscale/steppe-web.mjs each kept their own). No Foundry, no DOM: works in the model worker
// (ml/model-worker.mjs) and on the page.
//
// ORT's native WebGPU EP destroys its device on purpose when the last session on it is released (reason "destroyed"; see
// cutout/toonout.mjs header): that frees the GPU memory and is not a crash. A device counts as lost when it goes while our
// session still uses it, or for any other reason ("unknown": OOM, driver reset, a dead GPU process).

/**
 * Is a WebGPU `lost` a real device loss? ONNX Runtime destroys its device on purpose when the last session on it is
 * released (reason "destroyed"); that is not a loss when we had released the device's sessions ourselves. A destroy while
 * our session still runs on it, or any other reason ("unknown": OOM, driver reset, GPU process), is.
 */
export const realLoss = (reason, wasReleased) => !(reason === "destroyed" && wasReleased);

/** Device loss / a dead GPU process in an error's text (the owner's report: mapAsync "A valid external Instance reference no longer exists"). */
export const deviceLost = (e) => /external Instance reference|Device (is )?lost|device was lost|mapAsync|DXGI_ERROR_DEVICE|context lost|GPU process/i.test(String(e?.message ?? e));
export const gpuLostError = () => Object.assign(new Error("WebGPU device lost"), { code: "gpuLost" });

const PENDING = Symbol("pending");

/**
 * One engine's watcher in this realm. `label` names it in the console.
 *   w.watch(T)       -> ORT's current device (a new one after every planned destroy), watched once; null when none
 *   w.planned(dev)   our sessions on `dev` are being released: its destroy is planned
 *   w.dead()         a real loss was seen (only a new realm helps: a fresh worker, or a page reload without one)
 *   w.kill()         count this realm's device as lost (an error said so)
 *   w.isLost(dev)    has `dev.lost` already settled?
 */
export function deviceWatcher(label) {
  let dead = false;
  const watched = new WeakSet(), released = new WeakSet();
  return {
    dead: () => dead,
    kill: () => { dead = true; },
    planned: (dev) => { if (dev) released.add(dev); },
    async isLost(dev) { return !!dev?.lost && (await Promise.race([dev.lost, Promise.resolve(PENDING)])) !== PENDING; },
    async watch(T) {
      try {
        const dev = await T.env?.backends?.onnx?.webgpu?.device;
        if (!dev?.lost) return null;
        if (watched.has(dev)) return dev;
        watched.add(dev);
        dev.lost.then((info) => {
          if (!realLoss(info?.reason, released.has(dev))) return;
          dead = true;
          console.warn(`moinens-ai-gen | ${label}: WebGPU device lost (${info?.reason ?? ""}): ${info?.message ?? ""}`);
        });
        return dev;
      } catch { return null; }   // no device handle in this runtime
    }
  };
}
