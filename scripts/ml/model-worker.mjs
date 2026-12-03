// The one model worker of the module's local AI engines (2026-12-03; generalised from the ToonOut worker of 2026-12-02,
// owner: "robię toon out i wycinanie przycina mi komputer, foundry ... zresetowało mi foundry przez brak pamięci", then
// "Sprawdź też inne modele pod tym kątem"). ONNX Runtime Web does its WASM work (graph parse and optimisation of every
// session, the weights copied into its heap, pre / post-processing, outputs read back) on the thread that runs it, and its
// WASM heap never shrinks while the realm lives. Here Foundry's page keeps drawing, and everything goes with the worker
// when ml/model-host.mjs ends it (keepMs after its last run, or at once when another engine starts: one engine resident).
//
// One script, one worker per engine: new URL("./model-worker.mjs?engine=<name>"). The engines (no Foundry, no DOM; each
// also runs on the page when the browser has no Worker):
//   toonout  cutout/toonout-run.mjs   ToonOut's segment chain
//   depth    depth/infer.mjs          depth / figure-mask pipelines (transformers.js) and the depth map's post-processing
//   steppe   upscale/steppe-run.mjs   Steppe's sessions (open .. tiles .. close; since 2026-12-03: making them froze the page 1.1 s)
// Messages: {id, op: "has"}                                -> {lib: bool, models: [key]}
//           {id, op: "lib", files: {name: Uint8Array}}     the runtime asset (transformers.js + ORT .mjs + .wasm): copies, moved
//           {id, op: "model", key, data, files}            a model asset (key = id@version), its bytes moved here; replaces the last one
//           {id, op: "put", name, length, at, part}        a slice of a big array (model-host run's `pieces`), set at `at` into
//                                                          args[name] of the next run (a new array when `at` is 0)
//           {id, op: "run", task, args, reuse, keep}       the engine's work -> progress {id, progress}, then the value; reuse /
//                                                          keep {name: tag}: pieces kept from the last run / kept for the next
//                                                          (ml/pieces.mjs; a kept piece is never moved or changed by a task)
//           {id, op: "abort"}                              the running work stops at its next check
// Answers: {id, ok: true, r} | {id, ok: false, error, code, name}.
import { importRuntime, configureRuntime, servingFetch } from "../depth/runtime.mjs";
import { HF_HOST } from "../depth/plan.mjs";
import * as toonout from "../cutout/toonout-run.mjs";
import * as depth from "../depth/infer.mjs";
import * as steppe from "../upscale/steppe-run.mjs";
import { pieceStore } from "./pieces.mjs";

const ENGINES = { toonout, depth, steppe };
const eng = ENGINES[new URL(import.meta.url).searchParams.get("engine")] ?? null;
/** The realm's state the engines share: T = the library, models = key -> {data, files: Map}. */
const ctx = { T: null, models: new Map(), stop: false, pieces: pieceStore() };

const asMap = (o) => new Map(Object.entries(o ?? {}));
const fail = (id, e) => self.postMessage({ id, ok: false, error: String(e?.message ?? e), code: e?.code ?? null, name: e?.name ?? null });

self.onmessage = async (ev) => {
  const d = ev.data ?? {};
  const { id, op } = d;
  try {
    if (!eng) throw new Error("model worker: unknown engine");
    if (op === "has") return self.postMessage({ id, ok: true, r: { lib: !!ctx.T, models: eng.loaded?.(ctx) ?? [...ctx.models.keys()] } });
    if (op === "abort") { ctx.stop = true; ctx.pieces.drop(); return self.postMessage({ id, ok: true, r: true }); }
    if (op === "lib") {
      if (!ctx.T) {
        const files = asMap(d.files);
        const { T, mjs } = await importRuntime(files);
        configureRuntime(T, files, mjs, { remoteHost: HF_HOST });
        T.env.fetch = servingFetch(T.env.fetch);   // model files are served from memory; any other URL of the model host: 404
        ctx.T = T;
      }
      return self.postMessage({ id, ok: true, r: true });
    }
    if (op === "model") {
      await eng.forget?.(ctx);   // the engine's sessions of the last model go first
      ctx.models.clear();
      ctx.models.set(d.key, { data: d.data ?? null, files: asMap(d.files) });
      return self.postMessage({ id, ok: true, r: true });
    }
    if (op === "put") { ctx.pieces.put(d); return self.postMessage({ id, ok: true, r: true }); }
    if (op === "run") {
      ctx.stop = false;
      const io = { aborted: () => ctx.stop, progress: (p) => self.postMessage({ id, progress: p }) };
      const args = ctx.pieces.args(d);
      const { value, transfer = [] } = await eng.work(ctx, d.task, args, io);
      return self.postMessage({ id, ok: true, r: value }, transfer);
    }
    throw new Error(`unknown op ${op}`);
  } catch (e) { fail(id, e); }
};
