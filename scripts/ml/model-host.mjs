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
import { modelSlot, frameBreather } from "../gpu-hold.mjs";
import { ioChunks } from "./gpu-io.mjs";

/** The worker's answer envelope -> workerClient's {progress} | {ok, value} | {ok: false, error (with code / name)}. */
export const modelAnswer = (d) => (d.progress ? { progress: d.progress }
  : d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { code: d.code ?? undefined, ...(d.name ? { name: d.name } : {}) }) });

/** The distinct ArrayBuffers of a Map / object of typed arrays (the transfer list of a model's files). */
export const buffersOf = (files) => [...new Set([...(files instanceof Map ? files.values() : Object.values(files ?? {}))].map((u) => u.buffer))];

/**
 * Largest piece of a big array the page copies to the worker in one task (bytes; run's `pieces`). 2026-12-03: postMessage
 * clones its whole message in ONE page task - the depth post's three full-size arrays at 1882x3344 (~75 MB) were a 68-96 ms
 * stall (aig-stall-prof depth). An 8 MB slice is a few ms; the next one is cut after the worker's answer, in a new task.
 * 4 MB since 2026-12-03: one 8 MB slice took 49 ms once (fresh memory under the depth post's load, aig-stall-prof depth2).
 */
export const PUT_CHUNK = 4 * 2 ** 20;

/** A typed array's tag for run's `keep` / reuse (by identity; the host holds no reference to the array). */
const tags = new WeakMap();
let tagSeq = 0;
const tagOf = (a) => { let t = tags.get(a); if (!t) tags.set(a, (t = ++tagSeq)); return t; };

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
  let kept = { worker: null, tags: new Map() };   // what the worker keeps from the last run (run's `keep`): name -> tag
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
        // copied (the page's own fallback may use it), but not by postMessage: its clone of ~27 MB was ONE 38 ms page task
        // (2026-12-03, aig-stall-prof steppe). Each file is copied in its own task (memcpy, a few ms) and the copies moved.
        const files = {};
        for (const [name, b] of await runtime()) { files[name] = b.slice(); await new Promise((r) => setTimeout(r, 0)); }
        await client.call({ op: "lib", files }, buffersOf(files));
      }
      let fed = false;
      if (model && !have.models.includes(model.key)) {
        const { data = null, files } = await model.load();
        await client.call({ op: "model", key: model.key, data, files: Object.fromEntries(files) }, buffersOf(files));
        fed = true;
      }
      return { loadMs: performance.now() - t0, fed };
    },
    /**
     * One piece of the engine's work in the worker. -> its value. The signal aborts it at its next check.
     * `pieces` {name: typed array | null}: big arrays the page keeps, copied in slices of at most PUT_CHUNK bytes (each slice
     * moved, one page task each) and given to the task as args[name] - the same values as a plain clone in `args`.
     * `keep` [name]: the worker keeps these pieces after the run (ml/pieces.mjs); the next run passing the SAME array object
     * (the page must not change it meanwhile) to the same worker does not send it again. A run frees what it does not keep.
     */
    async run(task, args = {}, transfer = [], { onProgress = null, signal = null, pieces = null, keep = [] } = {}) {
      const onAbort = () => client.call({ op: "abort" }).catch(() => {});
      signal?.addEventListener?.("abort", onAbort);
      const send = async (have) => {
        const reuse = {}, keepTags = {}, breathe = frameBreather();
        for (const [name, a] of Object.entries(pieces ?? {})) {
          if (!a) continue;
          const tag = tagOf(a);
          if (keep.includes(name)) keepTags[name] = tag;
          if (have.get(name) === tag) { reuse[name] = tag; continue; }
          const n = a.BYTES_PER_ELEMENT, parts = ioChunks(a.byteLength, PUT_CHUNK);
          for (const { off, len } of parts.length ? parts : [{ off: 0, len: 0 }]) {
            await breathe();   // a frame between the slices (they would run back to back otherwise)
            signal?.throwIfAborted?.();
            const part = a.slice(off / n, (off + len) / n);
            await client.call({ op: "put", name, length: a.length, at: off / n, part }, [part.buffer]);
          }
        }
        const value = await client.call({ op: "run", task, args, reuse, keep: keepTags }, transfer, { onProgress });
        kept = { worker, tags: new Map(Object.entries(keepTags)) };
        return value;
      };
      const worker = client.worker();
      const have = worker && kept.worker === worker ? kept.tags : new Map();
      kept = { worker: null, tags: new Map() };   // known again when this run answers
      try {
        try { return await send(have); }
        catch (e) {   // a kept piece is gone after all (a run came between): sent again, once
          if (e?.code !== "pieceGone" || transfer.length) throw e;
          return await send(new Map());
        }
      }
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
