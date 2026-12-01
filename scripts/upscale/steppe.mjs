// 2026-12-01 Steppe client: the GM's browser talks to ITS OWN ComfyUI (loopback only: the address setting accepts
// nothing else) over ComfyUI's HTTP API. No Foundry globals here except through the arguments, so the same code runs
// in node (dev/test-steppe.mjs with a mock fetch, dev/upscale/steppe-e2e.mjs against the real server).
// ComfyUI must answer cross-origin calls: start it with `--enable-cors-header` (comfy launch --background --
// --enable-cors-header). Nothing is ever downloaded: a run starts only when the model and VAE files are on disk.
import {
  STEPPE_FOLDER, STEPPE_MODEL, POLL_MS, TILE_TIMEOUT_MS, steppeGraph, steppeVerdict, historyResult
} from "./steppe-core.mjs";

const UPLOAD_DIR = "moinens-ai-gen";

const aborted = () => Object.assign(new Error("Aborted"), { name: "AbortError" });
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(aborted()); return; }
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.("abort", () => { clearTimeout(t); reject(aborted()); }, { once: true });
});

/** A network failure (nothing answered / CORS refused) = ComfyUI not reachable. */
const down = (url, e) => Object.assign(new Error(`ComfyUI is not reachable at ${url} (${e?.message ?? e}).`), { code: "comfyDown", cause: e });

async function call(url, path, { method = "GET", body, json = true, signal, timeout = 15000, fetchFn = globalThis.fetch } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeout);
  const onAbort = () => ctl.abort();
  signal?.addEventListener?.("abort", onAbort, { once: true });
  let res;
  try {
    res = await fetchFn(`${url}${path}`, {
      method, signal: ctl.signal, cache: "no-store",
      ...(body instanceof FormData ? { body } : body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {})
    });
  } catch (e) {
    if (signal?.aborted) throw Object.assign(new Error("Aborted"), { name: "AbortError" });
    throw down(url, e);
  } finally {
    clearTimeout(t);
    signal?.removeEventListener?.("abort", onAbort);
  }
  if (!res.ok) {
    let text = "";
    try { text = await res.text(); } catch { /* none */ }
    throw Object.assign(new Error(`ComfyUI ${method} ${path}: HTTP ${res.status} ${text.slice(0, 400)}`), { code: "comfyError", status: res.status });
  }
  return json ? res.json() : res;
}

/**
 * Is Steppe ready on this ComfyUI? Never downloads, never starts anything.
 * @returns {Promise<{ok:boolean, reason:""|"down"|"nodes"|"model"|"vae", detail?:string}>}
 */
export async function probeSteppe(url, { fetchFn, timeout = 4000 } = {}) {
  let nodes = false, models = null, vaes = null;
  try {
    const info = await call(url, "/object_info/SteppeUpscaleLatent", { timeout, fetchFn });
    nodes = !!info?.SteppeUpscaleLatent;
  } catch (e) {
    if (e?.code === "comfyDown") return { ...steppeVerdict({ reach: false }), detail: e.message };
    return { ...steppeVerdict({ reach: true, nodes: false }), detail: e.message };
  }
  try { models = await call(url, `/models/${STEPPE_FOLDER}`, { timeout, fetchFn }); } catch { models = null; }
  try { vaes = await call(url, "/models/vae", { timeout, fetchFn }); } catch { vaes = null; }
  return steppeVerdict({ reach: true, nodes, models, vaes });
}

/**
 * Upscale one picture (a PNG blob, already padded to the VAE grid) by 2^passes.
 * @param {Blob} blob
 * @param {{url:string, passes?:number, hff?:number, seed?:number, name?:string, clientId?:string, signal?:AbortSignal,
 *   fetchFn?:Function, poll?:number, timeout?:number, onQueued?:(id:string)=>void}} o
 * @returns {Promise<{blob:Blob, ms:number, promptId:string}>}
 */
export async function steppeUpscale(blob, { url, passes = 1, hff, seed = 0, name = "tile.png", clientId = "moinens-ai-gen", signal, fetchFn, poll = POLL_MS, timeout = TILE_TIMEOUT_MS, onQueued } = {}) {
  const t0 = Date.now();
  const fd = new FormData();
  fd.append("image", blob, name);
  fd.append("type", "input");
  fd.append("subfolder", UPLOAD_DIR);
  fd.append("overwrite", "true");
  const up = await call(url, "/upload/image", { method: "POST", body: fd, signal, fetchFn, timeout: 60000 });
  const image = up?.subfolder ? `${up.subfolder}/${up.name}` : up?.name ?? `${UPLOAD_DIR}/${name}`;
  const graph = steppeGraph({ image, passes, hff, seed, model: STEPPE_MODEL });
  const q = await call(url, "/prompt", { method: "POST", body: { prompt: graph, client_id: clientId }, signal, fetchFn });
  const promptId = q?.prompt_id;
  if (!promptId) throw Object.assign(new Error(`ComfyUI did not queue the graph: ${JSON.stringify(q?.node_errors ?? q).slice(0, 300)}`), { code: "comfyError" });
  onQueued?.(promptId);
  let res;
  try {
    for (;;) {
      if (Date.now() - t0 > timeout) throw Object.assign(new Error(`Steppe took longer than ${Math.round(timeout / 1000)} s.`), { code: "comfyTimeout" });
      await sleep(poll, signal);
      const h = await call(url, `/history/${encodeURIComponent(promptId)}`, { signal, fetchFn });
      res = historyResult(h?.[promptId]);
      if (res.done) break;
    }
  } catch (e) {
    // stopped by the GM (or timed out): take the graph off the queue / interrupt it, best effort
    if (e?.name === "AbortError" || e?.code === "comfyTimeout") await cancelPrompt(url, promptId, { fetchFn }).catch(() => {});
    throw e;
  }
  if (res.error) throw Object.assign(new Error(`Steppe: ${res.error}`), { code: "comfyError" });
  const qs = new URLSearchParams({ filename: res.image.filename, subfolder: res.image.subfolder, type: res.image.type });
  const r = await call(url, `/view?${qs}`, { json: false, signal, fetchFn, timeout: 120000 });
  return { blob: await r.blob(), ms: Date.now() - t0, promptId };
}

/** Remove a queued graph, or interrupt it when it is the one running. */
export async function cancelPrompt(url, promptId, { fetchFn } = {}) {
  await call(url, "/queue", { method: "POST", body: { delete: [promptId] }, fetchFn, json: false }).catch(() => {});
  const q = await call(url, "/queue", { fetchFn }).catch(() => null);
  const running = (q?.queue_running ?? []).some((x) => x?.[1] === promptId);
  if (running) await call(url, "/interrupt", { method: "POST", body: { prompt_id: promptId }, fetchFn, json: false }).catch(() => {});
}

/** Let ComfyUI unload its models and free VRAM (after a run: the same card draws the Foundry canvas). */
export const freeComfy = (url, { fetchFn } = {}) => call(url, "/free", { method: "POST", body: { unload_models: true, free_memory: true }, fetchFn, json: false }).catch(() => null);
