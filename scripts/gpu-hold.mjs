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
export function nextFrame(ms = 50) {
  return new Promise((res) => {
    const t = setTimeout(res, ms);
    try { globalThis.requestAnimationFrame?.(() => { clearTimeout(t); res(); }); } catch { /* no frames here */ }
  });
}

/**
 * For a loop of short page tasks (e.g. slices posted to a worker that answers at once): `await breathe()` between them waits
 * for a painted frame once `budgetMs` of work has gone by since the last one. 2026-12-03: back-to-back slice tasks left no
 * room for a frame (Chromium runs the next message before painting): ~14 slices of a depth post = a 79-97 ms frame.
 */
export function frameBreather(budgetMs = 8, frame = nextFrame) {
  const now = () => globalThis.performance?.now?.() ?? Date.now();
  let since = now();
  return async () => {
    if (now() - since < budgetMs) return;
    await frame();
    since = now();
  };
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

// ---- one model at a time in this client ----
// 2026-12-03 (owner: "upewnij się można mieć na raz tylko jeden model odpalony. Żeby przy kilku operacjach na raz się nie
// wywalało"): every local model run of the page (ToonOut, depth + figure mask + its post, Steppe) goes through ONE FIFO slot.
// Before, each engine only serialised itself (ToonOut's and Steppe's own `busy`; depth none), and the cross-tab lock
// "moinen-gpu" is re-entrant inside a page on purpose (shared/assets/locks.mjs), so a cutout, a depth run and an upscale
// started together loaded and ran their models side by side.
//   - one slot at a time across all engines; the others wait in order (FIFO); a slot also takes the cross-tab lock, so
//     another tab of the same browser waits too
//   - an AbortSignal takes a waiting run out of the line (AbortError); a running one stops at its engine's next check and
//     frees the slot when it returns
//   - a run that throws frees the slot like any other (the next one starts)
//   - engine swap: when the slot goes to another engine than the last one, the last engine's releasers run first (its
//     worker ends, its page bytes are dropped), so two engines' models are never resident together
//   - nesting: a step inside a running slot passes {within: slot} and runs in it (no second turn: no deadlock)
//   - while a slot runs the page's parallax is held (holdGpu above), unless {hold: false} (a CPU job of a model engine)
// Engines register their releasers once: modelSlot().engine("depth", () => ...).

/** Kinds of waiting reported to onWait: "model" = another run of this page holds the slot, "tab" = another tab. */
export const WAIT = Object.freeze({ model: "model", tab: "tab" });
const slotAbort = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

/**
 * A model queue. crossTab(fn, {signal, onWait}) -> fn's promise: the browser-wide lock taken inside the page slot (null:
 * none). hold() -> release: what a running slot holds besides (the parallax pause). settleMs: the wait after an engine
 * swap before the next engine loads. Pure (tests build their own).
 */
export function modelQueue({ crossTab = null, hold = holdGpu, now = () => globalThis.performance?.now?.() ?? Date.now(), traceMax = 200, settleMs = 0 } = {}) {
  const line = [];                 // waiting turns, oldest first: {grant}
  const releasers = new Map();     // engine -> Set(fn)
  const log = [];                  // {t, ev, engine, id}
  let current = null, resident = null, seq = 0;
  const note = (ev, engine, id) => { log.push({ t: Math.round(now()), ev, engine, id }); if (log.length > traceMax) log.shift(); };

  /** Free the resident engine's memory before `engine` loads (one engine resident). */
  async function swapTo(engine) {
    if (resident && resident !== engine) {
      const prev = resident;
      resident = null;
      for (const r of releasers.get(prev) ?? []) { try { await r(); } catch (e) { console.warn(`moinens-ai-gen | release ${prev}`, e); } }
      note("released", prev, null);
      if (settleMs > 0 && engine) await new Promise((r) => setTimeout(r, settleMs));   // an ended worker's memory goes back a moment later
    }
    resident = engine;
  }

  function next() {
    if (current || !line.length) return;
    line.shift().grant();
  }

  async function acquire(engine, { signal = null, onWait = null, onGo = null, hold: useHold = true } = {}) {
    if (signal?.aborted) throw slotAbort();
    const id = ++seq;
    let waited = false;
    if (current || line.length) {
      waited = true;
      note("wait", engine, id);
      try { onWait?.(WAIT.model); } catch { /* a status callback never breaks the queue */ }
      await new Promise((grant, fail) => {
        const me = { grant };
        line.push(me);
        signal?.addEventListener?.("abort", () => { const k = line.indexOf(me); if (k >= 0) { line.splice(k, 1); note("cancel", engine, id); fail(slotAbort()); } }, { once: true });
      });
    }
    const slot = { id, engine, waited, live: true };
    current = slot;
    let freeTab = null, letGo = () => {};
    const done = () => {
      if (!slot.live) return;
      slot.live = false;
      letGo();
      freeTab?.();
      note("end", slot.engine, id);
      if (current === slot) current = null;
      next();
    };
    slot.release = done;
    try {
      if (crossTab) {
        await new Promise((granted, failed) => {
          const freed = new Promise((r) => { freeTab = r; });
          crossTab(() => { granted(); return freed; }, { signal, onWait: () => { try { onWait?.(WAIT.tab); } catch { /* ignore */ } } }).catch(failed);
        });
      }
      await swapTo(engine);
      /** Use another engine inside this slot (a nested step): the current engine is released first. */
      slot.use = async (e) => { if (!slot.live) throw new Error("model slot already released"); slot.engine = e; await swapTo(e); };
      if (useHold) letGo = hold();
      note("start", engine, id);
    } catch (e) { done(); throw e; }
    if (waited) { try { onGo?.(); } catch { /* a status callback never breaks the queue */ } }
    return slot;
  }

  return {
    /**
     * Run fn(slot) holding the one model slot for `engine`. opts: signal, onWait(kind) (called once when the run has to
     * wait), onGo() (its turn came after a wait), within (a live slot of a running step: run inside it), hold (false: no
     * parallax pause).
     */
    async run(engine, fn, { within = null, ...opts } = {}) {
      if (within?.live) { await within.use(engine); return fn(within); }
      const slot = await acquire(engine, opts);
      try { return await fn(slot); } finally { slot.release(); }
    },
    /** A slot to hold across several calls (e.g. a Steppe run: open .. close); slot.release() frees it (idempotent). */
    acquire,
    /** Register a releaser of an engine's memory (worker end, page bytes); -> unregister. */
    engine(name, release) {
      if (!releasers.has(name)) releasers.set(name, new Set());
      releasers.get(name).add(release);
      return () => releasers.get(name)?.delete(release);
    },
    /** Release the resident engine now (nothing running). */
    async releaseResident() { if (!current) await swapTo(null); },
    busy: () => !!current,
    running: () => current?.engine ?? null,
    waiting: () => line.length,
    resident: () => resident,
    trace: () => log.slice()
  };
}

/** The page's wait (ms) after an engine swap, before the next engine loads (the ended worker's memory is returned). */
export const MODEL_SWAP_SETTLE_MS = 600;
let pageQueue = null;
/**
 * The page's one model queue (built on first use). Inside the page slot it takes the cross-tab lock "moinen-gpu" of the
 * shared asset loader (imported only here, on the page: this file also runs in the model worker for gpuPacer).
 */
export function modelSlot() {
  return (pageQueue ??= modelQueue({
    crossTab: async (fn, o) => (await import("./shared/assets/index.mjs")).withGpu(fn, o),
    // lane 20, 2026-12-03: a terminated model worker's ~5 GB left the renderer within ~0.5 s; without this wait the next
    // engine's first allocation landed on top of it (peak +200 MB over ToonOut alone in the "together" run)
    settleMs: MODEL_SWAP_SETTLE_MS
  }));
}
