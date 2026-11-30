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
