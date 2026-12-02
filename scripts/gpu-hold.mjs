// 2026-11-30 (B4): a local GPU step (ToonOut cutout, in-browser depth, its figure mask) holds the page's parallax while it
// runs. The portrait / token parallax pauses on purpose and comes back by itself when the last hold ends, instead of its
// frame guard reading the model's GPU time as its own cost and switching the effect off until a reload.
// Listeners: the local hook "moinensAiGen.gpuHold" (held: boolean); other modules (Talking Heads busts) may use it too.
let holds = 0;

/** Is a local GPU step running on this page? */
export const gpuHeld = () => holds > 0;

const announce = (held) => { try { globalThis.Hooks?.callAll?.("moinensAiGen.gpuHold", held); } catch (e) { console.warn("moinens-ai-gen | gpuHold", e); } };

/** Start a hold. @returns {() => void} release (idempotent) */
export function holdGpu() {
  holds++;
  if (holds === 1) announce(true);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    holds = Math.max(0, holds - 1);
    if (!holds) announce(false);
  };
}

/** Run `fn` under a hold. */
export async function withGpuHold(fn) {
  const release = holdGpu();
  try { return await fn(); } finally { release(); }
}

// 2026-12-02 (owner: "robię toon out i wycinanie przycina mi komputer, foundry. musi być spokojniejsze, nie takie
// agresywne"): calm pacing of a long local GPU job made of pieces (ToonOut's segments, Steppe's tiles). After each piece
// the job waits for a painted frame and rests a share of the time the piece took, so Foundry's canvas and the rest of the
// PC get the GPU (and this page's main thread) between pieces instead of one long burst. The model's maths is untouched.
/** Share of the wall time a paced job may keep the GPU busy (the rest is left to Foundry / the desktop). */
export const GPU_DUTY = 0.6;
/** Longest rest after one piece (ms): a single slow piece never parks the job for long. */
export const GPU_REST_MAX_MS = 200;

/** Rest (ms) after a piece of work that took `workMs` at a `duty` share of the time (pure). */
export function paceRestMs(workMs, { duty = GPU_DUTY, maxMs = GPU_REST_MAX_MS } = {}) {
  if (!(workMs > 0) || !(duty > 0) || duty >= 1) return 0;
  return Math.min(maxMs, Math.round((workMs * (1 - duty)) / duty));
}

/** One painted frame, or at most `ms` (a hidden tab paints none). */
function nextFrame(ms = 50) {
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    try { globalThis.requestAnimationFrame?.(() => { clearTimeout(t); res(); }); } catch { /* no frames here */ }
  });
}

/**
 * A pacer for one GPU job: `await pace()` after each piece (the piece's time = since the previous pace() or the
 * pacer's start). Rests are added up in pace.restedMs.
 */
export function gpuPacer(opts = {}) {
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  let last = now();
  const pace = async () => {
    const work = now() - last;
    const t0 = now();
    await nextFrame();
    const rest = paceRestMs(work, opts) - (now() - t0);
    if (rest > 1) await new Promise((r) => setTimeout(r, rest));
    pace.restedMs += now() - t0;
    last = now();
  };
  pace.restedMs = 0;
  return pace;
}
