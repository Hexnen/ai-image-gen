// The ToonOut worker (2026-12-02, owner: "robię toon out i wycinanie przycina mi komputer, foundry ... zresetowało mi foundry
// przez brak pamięci"): ONNX Runtime and the segment chain (toonout-run.mjs) off the page's main thread. The page
// (toonout.mjs) loads the hash-checked files through moinen-assets and hands them over (the model's bytes are moved, not
// copied); this worker keeps them while it lives. toonout.mjs ends it TOONOUT_KEEP_MS after its last cutout, which frees the
// model bytes, ONNX Runtime's WASM heap (it never shrinks while the realm lives) and its WebGPU device.
// Messages: {id, op: "has"} -> {model: bool, lib: bool}
//           {id, op: "lib", files: {name: Uint8Array}}            the runtime asset (transformers.js + ORT .mjs + .wasm)
//           {id, op: "model", key, man, files: {name: Uint8Array}} the ToonOut asset (key = its version)
//           {id, op: "mask", input: Float32Array, res, base, dir, pace} -> progress {id, progress: {loaded, total}}, then {A, inferMs, restMs, segments}
//           {id, op: "abort"}                                      the running mask stops before its next segment
// Answers: {id, ok: true, r} | {id, ok: false, error, code, name}. No Foundry, no DOM.
import { importRuntime, configureRuntime } from "../depth/runtime.mjs";
import { runToonoutChain } from "./toonout-run.mjs";

let T = null, model = null, stop = false;

const asMap = (o) => new Map(Object.entries(o ?? {}));
const fail = (id, e) => self.postMessage({ id, ok: false, error: String(e?.message ?? e), code: e?.code ?? null, name: e?.name ?? null });

self.onmessage = async (ev) => {
  const d = ev.data ?? {};
  const { id, op } = d;
  try {
    if (op === "has") return self.postMessage({ id, ok: true, r: { model: model?.key ?? null, lib: !!T } });
    if (op === "abort") { stop = true; return self.postMessage({ id, ok: true, r: true }); }
    if (op === "lib") {
      if (!T) { const files = asMap(d.files); const { T: lib, mjs } = await importRuntime(files); T = configureRuntime(lib, files, mjs); }
      return self.postMessage({ id, ok: true, r: true });
    }
    if (op === "model") { model = { key: d.key, man: d.man, files: asMap(d.files) }; return self.postMessage({ id, ok: true, r: true }); }
    if (op === "mask") {
      if (!T || !model) throw Object.assign(new Error("ToonOut worker: no runtime / model"), { code: "noModel" });
      stop = false;
      const r = await runToonoutChain(T, {
        man: model.man, files: model.files, input: d.input, res: d.res, base: d.base, dir: d.dir, pace: d.pace ?? {},
        aborted: () => stop,
        onStep: (loaded, total) => self.postMessage({ id, progress: { loaded, total } })
      });
      return self.postMessage({ id, ok: true, r }, [r.A.buffer]);
    }
    throw new Error(`unknown op ${op}`);
  } catch (e) { fail(id, e); }
};
