// Runware: ONE paid task (cutout / upscale tile / depth) from this GM's browser, with everything a paid call of this
// module does (the same rules as generate-flow.mjs executeGeneration):
//   key      getKey("runware") (GM-only key store, key-vault.mjs); never logged, never in a message (redact.mjs knows it)
//   limits   reserveBudget(estimate) before the request (daily / monthly / per-request limits, parallel calls see it)
//   log      one call-log row per request (provider "runware", route = task type, real `cost` from the reply)
//   cost     recordCost(real cost); a request cancelled or timed out after it left keeps the estimate (it may be billed)
//   Pracownia  listed under "W toku" while in flight, with its Cancel
// The caller shows the estimate before the click (the click is the GM's yes, as for every paid run of the module).
// Every seam is injectable (deps), so dev/test-runware.mjs runs it in node with a fake fetch and no Foundry.
import { RUNWARE, RUNWARE_URL, REQUEST_TIMEOUT_MS, POLL_TOTAL_MS, POLL_START_MS, TASKS, buildTask, pollTask, readReply, errorKind, STOP_KINDS, runwareModel } from "./runware-core.mjs";
import { requireUsableKey } from "../key-check.mjs";

const tr = (key, data, fallback) => {
  try {
    const i = globalThis.game?.i18n;
    if (i?.has?.(key)) return data ? i.format(key, data) : i.localize(key);
  } catch { /* i18n not ready */ }
  return fallback;
};

const EN = {
  auth: "Runware refused the API key.",
  balance: "Not enough Runware credit.",
  forbidden: "The Runware key may not use this model.",
  rate: "Runware is busy (rate limit). Try again shortly.",
  timeout: "Runware did not answer in time (the task may still be billed).",
  server: "Runware server error. Try again later.",
  request: "Runware refused the request.",
  network: "Could not reach Runware (network).",
  noKey: "No Runware API key (set it in AI Gen: Start, API keys)."
};
const errText = (kind) => tr(`AIIMG.Runware.Err.${kind}`, null, EN[kind] ?? EN.request);

/** An error with `kind` / `code` / `status`; `stop` = later tiles / retries are pointless. Never carries the key. */
export function runwareError(kind, { status = 0, code = "", detail = "", redact = (s) => s } = {}) {
  const extra = [code, detail].filter(Boolean).join(": ");
  const e = new Error(redact(`${errText(kind)}${extra ? ` (${String(extra).slice(0, 300)})` : ""}`));
  e.name = kind === "timeout" ? "TimeoutError" : "RunwareError";
  Object.assign(e, { kind, code: kind === "noKey" ? "no-key" : code || kind, status, runware: true, stop: STOP_KINDS.includes(kind) || kind === "noKey" });
  return e;
}

const b64ToBytes = (b64) => {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
const bytesToB64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
/** data URI of a Blob (its own type; PNG when unknown). */
export async function blobToDataUri(blob) {
  const type = blob.type && /^image\//.test(blob.type) ? blob.type : "image/png";
  return `data:${type};base64,${bytesToB64(new Uint8Array(await blob.arrayBuffer()))}`;
}

const wait = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener?.("abort", () => { clearTimeout(t); reject(Object.assign(new Error("Cancelled."), { name: "AbortError" })); }, { once: true });
});

async function defaultDeps() {
  const [S, Lm, C, R, W] = await Promise.all([
    import("../settings.mjs"), import("../limits.mjs"), import("../call-log.mjs"), import("../redact.mjs"), import("../workshop/registry.mjs")
  ]);
  return {
    getKey: () => S.getKey(RUNWARE),
    reserveBudget: Lm.reserveBudget,
    recordCost: Lm.recordCost,
    logCall: C.logCall,
    redact: R.redact,
    startJob: W.startNowJob,
    fetch: (...a) => globalThis.fetch(...a),
    now: () => (globalThis.performance?.now?.() ?? Date.now()),
    wait
  };
}

let depsOverride = null;
/** Tests: replace the seams (null = the real ones). */
export function _setRunwareDeps(d) { depsOverride = d; }

/**
 * Run one task.
 * @param {object} o
 * @param {"cutout"|"upscale"|"depth"} o.tool
 * @param {string} o.model           AIR id
 * @param {Blob} o.image             the picture to send (already at the size to send)
 * @param {number} [o.factor]        upscale factor (upscale only)
 * @param {number} o.estimate        USD shown to the GM before the click (reserved against the limits)
 * @param {{w:number,h:number}} [o.size]  sent size (log)
 * @param {AbortSignal} [o.signal]   cancel (before sending: nothing billed; after: the estimate is kept, as for other providers)
 * @param {string} [o.caller]  [o.docName]  [o.docUuid]  [o.typeKey]  [o.img]  for the log and Pracownia
 * @param {object|false} [o.resume]  the picture is written to disk as it arrives (batch/now-hold.mjs; the result carries
 *   `held` for the caller to settle or release); false = the caller writes it at once itself
 * @returns {Promise<{blob:Blob, cost:number, costKind:"actual"|"estimated", ms:number, logId?:string, uuid:string}>}
 */
export async function runwareTask(o) {
  const d = depsOverride ?? (await defaultDeps());
  const redact = d.redact ?? ((s) => s);
  const model = o.model;
  const est = Math.max(0, Number(o.estimate) || 0);
  const ts = new Date().toISOString();
  const base = {
    ts, kind: "fast", provider: RUNWARE, model, route: TASKS[o.tool] ?? String(o.tool), size: o.size ? `${o.size.w}x${o.size.h}` : undefined,
    refsCount: 1, docUuid: o.docUuid, docName: o.docName, typeKey: o.typeKey, caller: o.caller ? String(o.caller).slice(0, 64) : undefined
  };
  const apiKey = requireUsableKey(d.getKey());
  if (!apiKey) throw runwareError("noKey");
  if (!runwareModel(o.tool, model)) throw runwareError("request", { code: "unknownModel", detail: model });
  if (o.signal?.aborted) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
  let release;
  try { release = d.reserveBudget(est, { count: 1, perRequest: est }); }
  catch (e) {
    try { await d.logCall({ ...base, kind: "limit-blocked", status: "blocked", cost: est, costKind: "estimated", error: redact(e?.message ?? String(e)), durationMs: 0 }); } catch { /* log only */ }
    e.aiimgLogged = true;
    throw e;
  }
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(o.signal?.reason);
  o.signal?.addEventListener?.("abort", onAbort, { once: true });
  const endJob = d.startJob?.({ uuid: o.docUuid, name: o.docName, img: o.img, typeKey: o.typeKey, caller: o.caller ?? "", count: 1, estimate: est, cancel: () => ctl.abort() }) ?? (() => {});
  const t0 = d.now();
  let sent = false;
  let hold = null;
  try {
    // loaded before the paid call: nothing may stand between its answer and the file
    if (o.resume !== false) {
      try {
        const { startHold } = await import("../batch/now-hold.mjs");
        hold = startHold({ provider: RUNWARE, model, meta: { typeKey: o.typeKey, name: o.docName || String(o.tool) }, resume: o.resume });
      } catch (e) { console.warn("moinens-ai-gen | runware: the picture will not be held on disk", e); }
    }
    const image = await blobToDataUri(o.image);
    const task = buildTask(o.tool, { model, image, factor: o.factor });
    const post = async (body) => {
      const timer = AbortSignal.timeout?.(REQUEST_TIMEOUT_MS);
      const signal = timer && typeof AbortSignal.any === "function" ? AbortSignal.any([ctl.signal, timer]) : ctl.signal;
      let res;
      try {
        sent = true;
        res = await d.fetch(RUNWARE_URL, {
          method: "POST", credentials: "omit", cache: "no-store", signal,
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
      } catch (e) {
        if (e?.name === "AbortError" && ctl.signal.aborted) throw e;
        if (e?.name === "TimeoutError" || e?.name === "AbortError") throw runwareError("timeout");
        throw runwareError("network", { detail: e?.message ?? "" });
      }
      let json = null;
      try { json = await res.json(); } catch { json = null; }
      if (!res.ok && !(json?.data?.length)) {
        const err = json?.errors?.[0] ?? {};
        throw runwareError(errorKind(res.status, err.code), { status: res.status, code: String(err.code ?? ""), detail: String(err.message ?? ""), redact });
      }
      return json;
    };
    let r = readReply(await post([task]), task.taskUUID);
    // longer than Runware's 120 s sync window: poll getResponse (back-off from 2 s) until POLL_TOTAL_MS
    let delay = POLL_START_MS;
    while (r.state === "processing") {
      if (d.now() - t0 > POLL_TOTAL_MS) throw runwareError("timeout");
      await d.wait(delay, ctl.signal);
      delay = Math.min(delay * 1.5, 10_000);
      r = readReply(await post([pollTask(task.taskUUID)]), task.taskUUID);
    }
    if (r.state === "error") throw runwareError(errorKind(0, r.code), { code: r.code, detail: r.message, redact });
    let bytes, mime = r.mime;
    if (r.b64) bytes = b64ToBytes(r.b64);
    else {
      // a URL only when the reply had no base64 (it never should: base64Data is asked); im.runware.ai CORS is unverified
      const res = await d.fetch(r.url, { credentials: "omit", signal: ctl.signal });
      if (!res.ok) throw runwareError("request", { status: res.status, code: "download" });
      const b = await res.blob();
      bytes = new Uint8Array(await b.arrayBuffer());
      mime = b.type || mime;
    }
    const blob = new Blob([bytes], { type: mime || "image/png" });
    const costKind = r.cost == null ? "estimated" : "actual";
    const cost = r.cost == null ? est : r.cost;
    const ms = d.now() - t0;
    const held = await hold?.add({ blob, cost });
    const entry = await d.logCall({ ...base, status: "ok", durationMs: ms, cost, costKind });
    if (held && entry?.id) hold.note(held.id, { logId: entry.id });
    try { await d.recordCost(cost); } catch (e) { console.warn("moinens-ai-gen | runware: could not record cost", cost, e); }
    return { blob, cost, costKind, ms, logId: entry?.id, uuid: r.uuid, ...(held ? { held } : {}) };
  } catch (e) {
    const cancelled = e?.name === "AbortError";
    // never sent: nothing billed, no log row; sent and cancelled / timed out: the estimate is kept (as executeGeneration)
    if (!sent) throw e;
    const keep = cancelled || e?.kind === "timeout" || e?.kind === "network";
    const cost = keep ? est : 0;
    try {
      await d.logCall({ ...base, status: cancelled ? "cancelled" : "error", durationMs: d.now() - t0, cost, costKind: "estimated", error: redact(e?.message ?? String(e)) });
    } catch { /* log only */ }
    e.aiimgLogged = true;
    throw e;
  } finally {
    o.signal?.removeEventListener?.("abort", onAbort);
    release();
    endJob();
  }
}

/**
 * A picture fitted inside `maxEdge` as PNG (browser: createImageBitmap + OffscreenCanvas). A picture already small enough
 * goes as its own bytes. -> {blob, w, h, srcW, srcH}
 */
export async function fitForSend(blob, maxEdge) {
  const bmp = await createImageBitmap(blob);
  try {
    const W = bmp.width, H = bmp.height;
    const k = Math.min(1, maxEdge / Math.max(W, H));
    if (k >= 1) return { blob, w: W, h: H, srcW: W, srcH: H };
    const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    const c = new OffscreenCanvas(w, h);
    const ctx = c.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(bmp, 0, 0, w, h);
    return { blob: await c.convertToBlob({ type: "image/png" }), w, h, srcW: W, srcH: H };
  } finally { bmp.close?.(); }
}
