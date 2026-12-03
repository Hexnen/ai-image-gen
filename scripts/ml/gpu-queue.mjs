// A paced WebGPU queue for ONNX Runtime Web's device (2026-12-03, owner: "opcja 1, i to samo dla wszystkich modeli": no
// long frames while a local model runs). No Foundry, no DOM: works in the model worker (ml/model-worker.mjs) and on the page.
//
// Why: measured on lane 20 (dev-shared/harness/suites/aig-gpu-hitch.mjs --only depth; timestamp queries on every compute
// pass of ORT's runs): one DA2 Large inference is ~110 passes, 0.67-0.75 s of GPU time, no pass over 55 ms when warm (117 ms
// on the first run), yet Foundry's frames stalled 333-345 ms during it. The GPU process's main thread was not busy (tasks
// of 30-55 ms); the frames waited on the GPU itself: ORT submits a command buffer every few passes and never waits, so
// the whole run sits in the GPU's queue at once and Foundry's own work queues behind it. A single pass is short; what
// was long was the queue.
//
// What this does: ORT's queue keeps at most PACE_INFLIGHT command buffers (1 by default) on the GPU - the next submit waits
// until the GPU has finished the oldest (`onSubmittedWorkDone`), so little of the model is ever queued ahead of Foundry's frame.
// Everything else that touches the queue's order waits its turn behind the held submits, in the order it was called:
// writeBuffer (its bytes copied at call time: ORT passes views of its WASM heap, which it reuses), onSubmittedWorkDone,
// a buffer's mapAsync and destroy, and the device's destroy. The commands, their order and their data are exactly ORT's:
// only WHEN they reach the GPU changes, so every result is bit-identical (checked with the checksums of every engine).
// ORT never sees the difference: its calls return as before, its awaits resolve later.
//
// One device = one pump. ToonOut makes a new device per segment; installing again on a device is a no-op.

/**
 * Command buffers of a model allowed on the GPU at once (default). Measured on lane 20 (2026-12-03, 3 DA2 Large portraits):
 * 1 = depth's longest frame 164 ms (unpaced 333-345 ms), inference time unchanged (1.1-1.3 s); 2 = longest 248 ms and slower
 * in that run. Steppe passes 2: its tiles are many small submits that each wait a round trip (845 ms per tile unpaced,
 * 1160 ms at 1, 910 ms at 2; longest frame 36-37 ms in all three).
 */
export const PACE_INFLIGHT = 1;
const PACED = Symbol("moinensAiGenPaced");
/** Every paced device's pump of this realm (a buffer does not know its device: mapAsync / destroy wait for all of them). */
const pumps = new Set();

/** The bytes a writeBuffer call means, copied now (ArrayBuffer: byte offset / size; a view: element offset / size). */
export function writeBytes(data, off = 0, size = undefined) {
  if (ArrayBuffer.isView(data)) {
    const el = data.BYTES_PER_ELEMENT ?? 1;
    const n = size ?? (data.byteLength / el - off);
    return new Uint8Array(data.buffer, data.byteOffset + off * el, n * el).slice();
  }
  const n = size ?? (data.byteLength - off);
  return new Uint8Array(data, off, n).slice();
}

/**
 * The ordered pump of one queue (pure: `submitNow(cbs)`, `doneNow()` -> Promise, the other ops are closures).
 * hold(fn) runs fn in order after every earlier op; submit(cbs) is one op; at most `inflight` submitted command buffers are
 * on the GPU at once (the next op waits for the oldest).
 * idle() -> a Promise resolved when nothing is held. stats: submits, waits, maxHeld.
 */
export function queuePump({ submitNow, doneNow, inflight = 1 }) {
  const ops = [];
  const flying = [];   // one done-promise per submitted command buffer still on the GPU (oldest first)
  let running = false;
  const idleWaiters = [];
  const stats = { submits: 0, waits: 0, maxHeld: 0 };
  const settleIdle = () => { if (!running && !ops.length) for (const r of idleWaiters.splice(0)) r(); };
  async function run() {
    running = true;
    try {
      for (;;) {
        while (ops.length) {
          const op = ops.shift();
          if (op.submit) {
            submitNow(op.submit);
            stats.submits++;
            flying.push(Promise.resolve().then(doneNow).catch(() => { /* a lost device: ORT's next call says so */ }));
            while (flying.length >= inflight) { stats.waits++; await flying.shift(); }
          } else {
            try { op.fn(); } catch (e) { console.warn("moinens-ai-gen | paced queue", e); }
          }
        }
        if (!flying.length) break;
        await flying.shift();   // idle = nothing of ours left on the GPU; ops queued meanwhile are run first (loop)
      }
    } finally { running = false; settleIdle(); }
  }
  const push = (op) => { ops.push(op); stats.maxHeld = Math.max(stats.maxHeld, ops.length); if (!running) run(); };
  return {
    stats,
    busy: () => running || ops.length > 0,
    /** fn now when nothing is held, else in its turn. */
    hold(fn) { if (!running && !ops.length) fn(); else push({ fn }); },
    submit(cbs) { push({ submit: cbs }); },
    idle() { return running || ops.length ? new Promise((r) => idleWaiters.push(r)) : Promise.resolve(); }
  };
}

/** Resolves when no paced queue of this realm holds anything. */
export async function pacedIdle() { for (const p of [...pumps]) await p.idle(); }

let patchedBuffers = false;
/** GPUBuffer.mapAsync / destroy wait behind the held queue ops (once per realm; untouched while nothing is paced). */
function patchBuffers() {
  if (patchedBuffers || !globalThis.GPUBuffer?.prototype) return;
  patchedBuffers = true;
  const P = globalThis.GPUBuffer.prototype;
  const mapAsync = P.mapAsync, destroy = P.destroy;
  P.mapAsync = function (...a) {
    if (![...pumps].some((p) => p.busy())) return mapAsync.apply(this, a);
    return pacedIdle().then(() => mapAsync.apply(this, a));
  };
  P.destroy = function (...a) {
    const busy = [...pumps].filter((p) => p.busy());
    if (!busy.length) return destroy.apply(this, a);
    let left = busy.length;
    for (const p of busy) p.hold(() => { if (--left === 0) destroy.apply(this, a); });
  };
}

/**
 * Pace ORT's device (null / no queue: nothing). Idempotent per device. -> the pump (stats) or null.
 * The device's destroy waits behind the held ops too; its pump is dropped when it is lost.
 */
export function paceDevice(device, { inflight = PACE_INFLIGHT } = {}) {
  const q = device?.queue;
  if (!q || typeof q.submit !== "function") return null;
  if (device[PACED]) return device[PACED];
  const submit = q.submit.bind(q), writeBuffer = q.writeBuffer.bind(q), done = q.onSubmittedWorkDone?.bind(q);
  if (!done) return null;
  const pump = queuePump({ submitNow: submit, doneNow: done, inflight });
  q.submit = (cbs) => pump.submit([...cbs]);
  q.writeBuffer = (buffer, offset, data, dataOffset, size) => {
    if (!pump.busy()) return writeBuffer(buffer, offset, data, dataOffset, size);
    const bytes = writeBytes(data, dataOffset ?? 0, size);
    pump.hold(() => writeBuffer(buffer, offset, bytes));
  };
  q.onSubmittedWorkDone = () => pump.idle().then(() => done());
  const destroyDevice = device.destroy?.bind(device);
  if (destroyDevice) device.destroy = () => pump.hold(destroyDevice);
  device[PACED] = pump;
  pumps.add(pump);
  device.lost?.then?.(() => pumps.delete(pump));
  patchBuffers();
  return pump;
}
