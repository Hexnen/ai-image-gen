// The vendored transformers.js / ONNX Runtime Web runtime from its hash-checked bytes (asset "transformers-runtime"):
// imported from blob URLs and pinned (no browser cache, no CDN, our WASM binary). Shared by the page (depth/engine.mjs
// loadLib) and the model worker (ml/model-worker.mjs; ToonOut since 2026-12-02, depth since 2026-12-03): no Foundry, no DOM.
import { HF_HOST } from "./plan.mjs";

export const RUNTIME_JS = "transformers.min.js";
export const RUNTIME_MJS = "ort-wasm-simd-threaded.asyncify.mjs";
export const RUNTIME_WASM = "ort-wasm-simd-threaded.asyncify.wasm";

/** files: Map(name -> Uint8Array) of the runtime asset -> {T, mjs} (the library; the ORT factory's blob URL, kept for the realm's life). */
export async function importRuntime(files) {
  const url = (name, type) => URL.createObjectURL(new Blob([files.get(name)], { type }));
  const T = await import(url(RUNTIME_JS, "text/javascript"));
  // the ORT factory is imported by ORT itself when the first session is made: its blob URL stays for the realm's life
  return { T, mjs: url(RUNTIME_MJS, "text/javascript") };
}

/** Pin the library: no browser / file cache, our WASM binary and factory, WASM on this thread (no proxy). */
export function configureRuntime(T, files, mjs, { remoteHost } = {}) {
  const env = T.env;
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  if (remoteHost) env.remoteHost = remoteHost;
  env.useBrowserCache = false;
  env.useFSCache = false;
  env.useWasmCache = false;
  const wasm = env.backends.onnx.wasm;
  const bin = files.get(RUNTIME_WASM);
  wasm.wasmBinary = bin.buffer.byteLength === bin.byteLength ? bin.buffer : bin.slice().buffer;
  wasm.wasmPaths = { mjs };
  wasm.proxy = false;
  return T;
}

// ---- model files served to transformers.js from memory (moved here from engine.mjs, 2026-12-03: the depth engine runs in
// the model worker too, ml/model-worker.mjs) ----
/** URL without query -> Uint8Array: the checked bytes of the model files a load in this realm is making a session from. */
export const served = new Map();
const urlOf = (x) => String(x instanceof Request ? x.url : x?.url ?? x).split("?")[0].split("#")[0];
/** env.fetch of the library: our checked bytes for the files we serve; any other huggingface.co URL is refused (404). */
export function servingFetch(next, log = (m) => console.log(`moinens-ai-gen | ${m}`)) {
  return async (input, init = undefined) => {
    const u = urlOf(input);
    const b = served.get(u);
    if (b) {
      const headers = { "content-length": String(b.byteLength), "content-type": "application/octet-stream" };
      return init?.method === "HEAD" ? new Response(null, { status: 200, headers }) : new Response(b, { status: 200, headers });
    }
    if (u.startsWith(HF_HOST)) {
      log(`not in assets.json, not fetched: ${u}`);
      return new Response(null, { status: 404, statusText: "Not in assets.json" });
    }
    return next(input, init);
  };
}
