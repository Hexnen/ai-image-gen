// The vendored transformers.js / ONNX Runtime Web runtime from its hash-checked bytes (asset "transformers-runtime"):
// imported from blob URLs and pinned (no browser cache, no CDN, our WASM binary). Shared by the page (depth/engine.mjs
// loadLib) and the ToonOut worker (cutout/toonout-worker.mjs, 2026-12-02): no Foundry, no DOM, works in a worker.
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
