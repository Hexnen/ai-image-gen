// The page side of the model worker (ml/model-worker.mjs; 2026-12-03, generalised from cutout/toonout.mjs of 2026-12-02 so
// every local engine that needs it - ToonOut, depth - gets the same calm treatment from ONE piece of code; Steppe too since
// 2026-12-03: making its sessions on the page was a 1.1 s main-thread freeze, upscale/steppe-run.mjs):
//   - the engine runs in its own module worker (one script, ?engine=<name>), off Foundry's main thread
//   - the runtime (transformers.js + ORT, ~27 MB) is copied in once per worker; a model's bytes are MOVED in (the page keeps
//     no copy) and only when the worker has not got that model (key = asset id @ version)
//   - the worker ends keepMs after its last answer, and at once when another engine takes the page's model slot
//     (gpu-hold.mjs modelSlot: one model run at a time in the page, one engine resident): its bytes, ORT's WASM heap (which
//     never shrinks while a realm lives) and its WebGPU device go with it. A crash (e.g. out of memory) fails that run
//     only; the next run starts a fresh worker.
//   - feed() and run() are called inside the caller's model slot (toonout.mjs, depth/engine.mjs): this file does not queue
//   - an AbortSignal stops the running work at its next check
//   - no Worker in this browser: worker() answers null and the caller runs the same engine code on the page, as before
import { MODULE_ID } from "../constants.mjs";
import { RUNTIME_ASSET } from "../depth/plan.mjs";
import { workerClient } from "../img/worker-client.mjs";
import { assets } from "../shared/assets/index.mjs";
import { modelSlot } from "../gpu-hold.mjs";

/** The worker's answer envelope -> workerClient's {progress} | {ok, value} | {ok: false, error (with code / name)}. */
export const modelAnswer = (d) => (d.progress ? { progress: d.progress }
  : d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { code: d.code ?? undefined, ...(d.name ? { name: d.name } : {}) }) });

/** The distinct ArrayBuffers of a Map / object of typed arrays (the transfer list of a model's files). */
export const buffersOf = (files) => [...new Set([...(files instanceof Map ? files.values() : Object.values(files ?? {}))].map((u) => u.buffer))];

/** Codes after which this engine's worker is ended at once (its device / heap cannot be trusted any more). */
export const FATAL_CODES = Object.freeze(["gpuLost", "runtimeBroken", "workerCrash"]);

/**
 * @param {"toonout"|"depth"|"steppe"} engine
 * @param {{keepMs: number, runtime?: () => Promise<Map>}} o  keepMs: how long the worker stays after its last answer (a batch
 *   runs several in a row); runtime: the runtime asset's files (tests pass their own)
 */
export function modelHost(engine, { keepMs, runtime = () => assets(MODULE_ID).load(RUNTIME_ASSET, { keepMs: 0 }) }) {
  const client = workerClient(new URL(`./model-worker.mjs?engine=${engine}`, import.meta.url), {
    name: `aiimg-${engine}`, guard: true, sticky: false, idleMs: keepMs, answer: modelAnswer,
    onCrash: (ev) => { ev?.preventDefault?.(); return Object.assign(new Error(ev?.message || `${engine} worker failed (out of memory?)`), { code: "workerCrash" }); }
  });
  const host = {
    engine,
    /** The worker (started when there is none), or null: no Worker here, run on the page. */
    worker: () => client.worker(),
    alive: () => client.alive(),
    stop: () => client.stop(),
    release: () => client.release(),
    /**
     * Runtime + model into the worker when it has not got them. `model` = {key, load: async () => ({data?, files: Map})}
     * (the files are moved). -> {loadMs, fed: bool}
     */
    async feed(model = null) {
      const t0 = performance.now();
      const have = await client.call({ op: "has" });
      if (!have.lib) {
        const lib = await runtime();
        await client.call({ op: "lib", files: Object.fromEntries(lib) });   // copied: the page's own fallback may use it
      }
      let fed = false;
      if (model && !have.models.includes(model.key)) {
        const { data = null, files } = await model.load();
        await client.call({ op: "model", key: model.key, data, files: Object.fromEntries(files) }, buffersOf(files));
        fed = true;
      }
      return { loadMs: performance.now() - t0, fed };
    },
    /** One piece of the engine's work in the worker. -> its value. The signal aborts it at its next check. */
    async run(task, args = {}, transfer = [], { onProgress = null, signal = null } = {}) {
      const onAbort = () => client.call({ op: "abort" }).catch(() => {});
      signal?.addEventListener?.("abort", onAbort);
      try { return await client.call({ op: "run", task, args }, transfer, { onProgress }); }
      catch (e) {
        // its memory and device go now (another job still running on it is answered first: never left hanging)
        if (FATAL_CODES.includes(e?.code)) { if (client.pending()) client.release(); else client.stop(); }
        throw e;
      } finally { signal?.removeEventListener?.("abort", onAbort); }
    }
  };
  modelSlot().engine(engine, () => client.release());   // another engine takes the slot: this worker ends first
  return host;
}
