// 2026-12-01 Steppe (ComfyUI-Steppe, github.com/tensorforger/STDev): a free LOCAL generative latent upscaler as an
// Upscale engine ("steppe" in the Upscale tab's provider list) and as the character pipeline's first step. Pure parts
// only (no Foundry, no DOM, no network): constants, how many ×2 passes, the tile size for 8 GB VRAM, the ComfyUI API
// graph, the readiness verdict of the server's answers, the 16 px padding of a tile and its crop back.
// Tested in dev/test-steppe.mjs. The client (fetch to ComfyUI): steppe.mjs. Notes: dev/upscale/upscale-notes.md.
//
// How it fits the Upscale feature: Steppe is one more "model" of the tile pipeline. Every tile is sent at its OWN
// resolution (padded to a multiple of 16, the FLUX.2 VAE grid), Steppe returns it 2× (one pass) or 4× (two chained
// passes) and the existing stitcher crops the padding, aligns (the VAE round-trip shifts geometry slightly), locks the
// colours to the original (it also shifts colour slightly) and blends the overlaps. Whole images are NOT sent in one
// go: a 2160×3840 → 4320×7680 whole-image run aborted ComfyUI natively (Fatal Python error: Aborted in Steppe's
// from_residual, 2026-12-01, 16 GB RAM with ~1.3 GB free); tiles of at most STEPPE_EDGE output px keep it small.

/** Engine id stored as the Upscale "provider" (cfg.upscale.provider, job state .provider). */
export const STEPPE = "steppe";
/** The installed 1-step FLUX.2 model (README: the default; 385 MB). Only this file, never a download. */
export const STEPPE_MODEL = "steppe_flux_2_200M_1step.safetensors";
/** The FLUX.2 VAE the model was trained on. */
export const STEPPE_VAE = "flux2-vae.safetensors";
/** Model folder of the node pack (ComfyUI GET /models/<folder> lists the files really on disk). */
export const STEPPE_FOLDER = "latent_upscale_models";
/** Longest output side of one tile (px). 2048 = a 1024 px source tile at ×2 (measured: ~2-4 s warm on an RTX 3070 Ti). */
export const STEPPE_EDGE = 2048;
/** FLUX.2 VAE grid: the tile is padded to a multiple of this (ComfyUI would crop it otherwise). */
export const STEPPE_PAD = 16;
/** VAE (de)coding tile size when tiled VAE is asked for. Tiles of at most STEPPE_EDGE px decode in one piece: tiled
 *  encode + decode cost ~4 s more per 1024 px tile (9.2-10.4 s vs 5.3-5.9 s, measured 2026-12-01), so it is off by default. */
export const VAE_TILE = 1024;
/** Default sharpness (Steppe's own default 0.9; -1 = the model chooses). */
export const DEFAULT_HFF = 0.9;
/** Most ×2 passes: 2 = ×4 (×3 = ×4, then the stitcher shrinks it). */
export const MAX_PASSES = 2;
/** Polling of /history (s). Faster polling exhausted Windows sockets in the benchmark (WinError 10055 at 0.25 s). */
export const POLL_MS = 1000;
/** One tile may take this long before the run gives up (cold start loads ~550 MB of models). */
export const TILE_TIMEOUT_MS = 10 * 60 * 1000;

/** hff from a stored / form value: -1..1, two decimals; anything else = default. */
export function normalizeHff(v, d = DEFAULT_HFF) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return d;
  return Math.round(Math.min(1, Math.max(-1, n)) * 100) / 100;
}

/** ×2 passes for a real scale (1 for ≤ 2, else 2). */
export const passesFor = (scale) => (Number(scale) > 2 + 1e-6 ? MAX_PASSES : 1);

/** Source tile edge for a real scale: STEPPE_EDGE / 2^passes (1024 at ×2, 512 at ×3 / ×4). */
export const steppeTile = (scale, edge = STEPPE_EDGE) => Math.max(128, Math.floor(edge / 2 ** passesFor(scale)));

/** Size padded up to the VAE grid. */
export const padSize = (w, h, m = STEPPE_PAD) => ({ w: Math.ceil(Math.max(1, w) / m) * m, h: Math.ceil(Math.max(1, h) / m) * m });

/**
 * The part of a padded tile's result that belongs to the tile: the result (bw×bh) is the padded tile (pw×ph) scaled,
 * so the tile itself is its top-left (tw/pw, th/ph) share. @returns {{sx, sy, sw, sh}}
 */
export function padCrop(tw, th, bw, bh, m = STEPPE_PAD) {
  const p = padSize(tw, th, m);
  return { sx: 0, sy: 0, sw: Math.max(1, Math.round((bw * tw) / p.w)), sh: Math.max(1, Math.round((bh * th) / p.h)) };
}

/**
 * ComfyUI API graph (the one measured in the benchmark): LoadImage → VAEEncode → SteppeUpscaleLatent ×passes →
 * VAEDecode (tiled variants with `tiledVae`) → PreviewImage (a temp file: ComfyUI's output folder does not fill up; temp is cleared on its start).
 */
export function steppeGraph({ image, passes = 1, hff = DEFAULT_HFF, seed = 0, model = STEPPE_MODEL, vae = STEPPE_VAE, tile = VAE_TILE, tiledVae = false }) {
  const n = Math.min(MAX_PASSES, Math.max(1, Math.round(Number(passes) || 1)));
  const tiled = (extra) => ({ tile_size: tile, overlap: 64, temporal_size: 64, temporal_overlap: 8, ...extra });
  const g = {
    1: { class_type: "LoadImage", inputs: { image } },
    2: { class_type: "VAELoader", inputs: { vae_name: vae } },
    3: tiledVae ? { class_type: "VAEEncodeTiled", inputs: tiled({ pixels: ["1", 0], vae: ["2", 0] }) } : { class_type: "VAEEncode", inputs: { pixels: ["1", 0], vae: ["2", 0] } },
    4: { class_type: "SteppeLoadUpscaler", inputs: { model_name: model, dtype: "auto" } }
  };
  let last = ["3", 0];
  for (let i = 0; i < n; i++) {
    const id = String(10 + i);
    g[id] = { class_type: "SteppeUpscaleLatent", inputs: { upscaler: ["4", 0], latent: last, spatial: true, temporal: false, hff: normalizeHff(hff), guidance: 1, steps: 0, seed: Math.max(0, Math.floor(Number(seed) || 0)) } };
    last = [id, 0];
  }
  g[20] = tiledVae ? { class_type: "VAEDecodeTiled", inputs: tiled({ samples: last, vae: ["2", 0] }) } : { class_type: "VAEDecode", inputs: { samples: last, vae: ["2", 0] } };
  g[30] = { class_type: "PreviewImage", inputs: { images: ["20", 0] } };
  return g;
}

/**
 * Readiness from the server's answers. `reach` = false when nothing answered (not running / CORS), `nodes` = the
 * object_info of SteppeUpscaleLatent was there, `models` / `vaes` = file lists of GET /models/<folder>.
 * @returns {{ok:boolean, reason:""|"down"|"nodes"|"model"|"vae"}}
 */
export function steppeVerdict({ reach, nodes, models, vaes }) {
  if (!reach) return { ok: false, reason: "down" };
  if (!nodes) return { ok: false, reason: "nodes" };
  // the loader lists released models even when missing and DOWNLOADS them on use: run only with the file on disk
  if (!Array.isArray(models) || !models.includes(STEPPE_MODEL)) return { ok: false, reason: "model" };
  if (!Array.isArray(vaes) || !vaes.includes(STEPPE_VAE)) return { ok: false, reason: "vae" };
  return { ok: true, reason: "" };
}

/** The first image of a finished /history entry ({filename, subfolder, type}) or null; error text when it failed. */
export function historyResult(entry) {
  if (!entry) return { done: false };
  const st = entry.status ?? {};
  if (st.status_str === "error" || (st.completed === false && st.messages?.some?.((m) => m?.[0] === "execution_error"))) {
    const m = (st.messages ?? []).find((x) => x?.[0] === "execution_error")?.[1] ?? {};
    return { done: true, error: String(m.exception_message ?? m.exception_type ?? "ComfyUI execution error").slice(0, 300) };
  }
  for (const out of Object.values(entry.outputs ?? {})) {
    const img = out?.images?.[0];
    if (img?.filename) return { done: true, image: { filename: img.filename, subfolder: img.subfolder ?? "", type: img.type ?? "temp" } };
  }
  return st.completed || st.status_str === "success" ? { done: true, error: "ComfyUI returned no image." } : { done: false };
}
