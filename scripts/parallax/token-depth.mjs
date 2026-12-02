// Token parallax: depth textures (C7, 2026-11-30: split out of token-parallax.mjs). The CPU conditioning of a depth map in
// a Worker (inline fallback), and one PIXI texture per map revision shared by every token view (token-core createDepthCache).
import { MODULE_ID } from "../constants.mjs";
import { createDepthCache, prepareDepthTexture, TOKEN_CONDITION } from "./token-core.mjs";
import { workerClient } from "../img/worker-client.mjs";

const DEPTH_MAX_SIDE = 512;
const RELEASE_MS = 10_000;

/**
 * One per page (token-parallax.mjs). `counters` = the shared status counters (mutated here: workerMaps, inlineMaps,
 * depthLoads, depthDestroyed); `loadDelayMs()` = the checks' simulated load delay (tokenApi._test).
 * -> { acquire(info), release(entry, now), destroyAll(), entries(), workerState() }
 */
export function createTokenDepth({ counters, loadDelayMs = () => 0 }) {
  // W6-U (perf a): the CPU work (downscale, conditioning, binary16) runs in a Worker; inline after a yield as a fallback
  // cleanup AIG-11: the plumbing is the shared img/worker-client.mjs (no idle end; a crash breaks it for good)
  const depthWorker = workerClient(new URL("./token-depth-worker.mjs", import.meta.url), {
    guard: true, sticky: true,
    answer: (d) => (d.error ? { ok: false, error: new Error(d.error) } : { ok: true, value: d }),
    onCrash: (ev) => {
      console.warn(`${MODULE_ID} | token parallax: depth worker failed, conditioning on the page`, ev?.message ?? ev);
      return Object.assign(new Error("worker"), { retryInline: true });
    }
  });

  async function prepareOffThread(src) {
    if (depthWorker.worker()) {
      // copies: the source arrays stay usable for the inline fallback if the worker dies mid-job
      const D = Float32Array.from(src.D);
      const mask = src.mask ? Float32Array.from(src.mask) : null;
      try {
        const msg = { maxSide: DEPTH_MAX_SIDE, src: { D, mask, w: src.w, h: src.h, bits: src.bits, format: src.format } };
        const r = await depthWorker.call(msg, [D.buffer, ...(mask ? [mask.buffer] : [])]);
        counters.workerMaps++;
        return r;
      } catch (e) {
        if (!e?.retryInline) throw e;
      }
    }
    await new Promise((r) => setTimeout(r, 0));
    counters.inlineMaps++;
    return prepareDepthTexture(src, DEPTH_MAX_SIDE);
  }

  async function buildDepthTexture(info) {
    const L = await import("./parallax-load.mjs");
    // the loader encodes the path segments and adds `?v=<rev>` (W6-R/T; an older loader ignores `rev`: plain path)
    const spec = { path: info.depth, rev: info.rev || null, format: info.format, sidecar: info.sidecar };
    let c;
    if (typeof L.loadDepthConditioned === "function") {
      // W6-T loader: fetch + decode + downscale + condition + binary16 all in its worker
      const r = await L.loadDepthConditioned(spec, { maxSide: DEPTH_MAX_SIDE, condition: TOKEN_CONDITION, half: true });
      c = r?.cond?.half ? { half: r.cond.half, w: r.cond.w, h: r.cond.h } : await prepareOffThread(await L.loadDepth(spec));
      if (r?.cond?.half) counters.workerMaps++;
    } else {
      c = await prepareOffThread(await L.loadDepth(spec));
    }
    { const ms = loadDelayMs(); if (ms > 0) await new Promise((r) => setTimeout(r, ms)); }
    const base = PIXI.BaseTexture.fromBuffer(c.half, c.w, c.h, {
      format: PIXI.FORMATS.RGBA, type: PIXI.TYPES.HALF_FLOAT, scaleMode: PIXI.SCALE_MODES.LINEAR,
      mipmap: PIXI.MIPMAP_MODES.OFF, wrapMode: PIXI.WRAP_MODES.CLAMP, alphaMode: PIXI.ALPHA_MODES.NO_PREMULTIPLIED_ALPHA
    });
    counters.depthLoads++;
    return { tex: new PIXI.Texture(base), w: c.w, h: c.h };
  }

  /**
   * W6-U: one entry per depth map revision (token-core createDepthCache); a view keeps the ENTRY OBJECT it acquired and
   * releases exactly that one (a view torn down while loading used to release by path, i.e. the NEXT entry of the same
   * file after a redraw, whose texture was then destroyed under a live view).
   */
  const depthCache = createDepthCache({
    build: (info) => buildDepthTexture(info),
    dispose: (r) => { r.tex.destroy(true); counters.depthDestroyed++; },
    releaseMs: RELEASE_MS
  });

  return {
    acquire: (info) => depthCache.acquire(info),
    release: (e, now = false) => depthCache.release(e, now),
    destroyAll: () => depthCache.destroyAll(),
    entries: () => depthCache.entries(),
    workerState: () => (depthWorker.state() === "broken" ? "broken" : depthWorker.alive() ? "on" : "idle")
  };
}
