// moinen-assets: locks between the tabs of one browser (Web Locks, navigator.locks; same origin = same lock set).
//   asset lock "moinen-assets:<id>@<version>"  one download of an asset per browser at a time; the second tab waits, then
//                                              finds the blobs in the cache (the loader looks again after the wait)
//   GPU lock   "moinen-gpu"                    one heavy local model run (ToonOut, later DA3) per browser at a time on an
//                                              8 GB card; re-entrant inside a page (a run that starts another step of the
//                                              same page does not wait for itself)
// Without navigator.locks (node, an old browser) an in-page queue gives the same order inside the page only.

export const GPU_LOCK = "moinen-gpu";
export const assetLock = (asset) => `moinen-assets:${asset.id}@${asset.version}`;

const abortError = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

/** In-page stand-in for navigator.locks (exclusive mode, ifAvailable, signal). */
export function pageLocks() {
  const queues = new Map();   // name -> [{grant}]
  const held = new Set();
  const next = (name) => {
    const q = queues.get(name);
    if ( held.has(name) || !q?.length ) return;
    held.add(name);
    q.shift().grant();
  };
  return {
    async request(name, opts, fn) {
      if ( typeof opts === "function" ) { fn = opts; opts = {}; }
      if ( opts.ifAvailable && (held.has(name) || queues.get(name)?.length) ) return fn(null);
      if ( opts.signal?.aborted ) throw abortError();
      await new Promise((grant, fail) => {
        const q = queues.get(name) ?? [];
        queues.set(name, q);
        const me = { grant };
        q.push(me);
        opts.signal?.addEventListener?.("abort", () => { const k = q.indexOf(me); if ( k >= 0 ) { q.splice(k, 1); fail(abortError()); } }, { once: true });
        next(name);
      });
      try { return await fn({ name, mode: "exclusive" }); } finally { held.delete(name); next(name); }
    },
    async query() { return { held: [...held].map((name) => ({ name })), pending: [...queues].flatMap(([name, q]) => q.map(() => ({ name }))) }; }
  };
}

/** navigator.locks when there is one, else pageLocks(). */
export const locksOf = (api) => (api?.request ? api : pageLocks());

/**
 * Run `fn` holding lock `name`. onWait() is called once when another holder makes us wait (so the UI can say
 * "waiting for another tab"). signal aborts the wait.
 */
export async function withLock(locks, name, fn, { onWait, signal } = {}) {
  let out, ran = false;
  await locks.request(name, { ifAvailable: true }, async (l) => { if ( !l ) return; ran = true; out = await fn(); });
  if ( ran ) return out;
  onWait?.();
  return locks.request(name, signal ? { signal } : {}, () => fn());
}

/**
 * The page's re-entrant handle on the cross-tab GPU lock: the first run of the page takes the Web Lock and keeps it while
 * any run of the page is inside; the last one out lets it go.
 */
export function createGpuLock(locks, name = GPU_LOCK) {
  let count = 0, hold = null;
  const acquire = (onWait) => {
    let free, granted, failed;
    const ready = new Promise((a, b) => { granted = a; failed = b; });
    const freed = new Promise((r) => { free = r; });
    ready.catch(() => {});
    withLock(locks, name, () => { granted(); return freed; }, { onWait }).catch(failed);
    return { ready, free };
  };
  return {
    /** Run fn under the lock. onWait(): another tab holds it (called once). signal: stop waiting. */
    async run(fn, { onWait, signal } = {}) {
      count++;
      try {
        hold ??= acquire(onWait);
        const h = hold;
        if ( signal ) {
          if ( signal.aborted ) throw abortError();
          await Promise.race([h.ready, new Promise((_, b) => signal.addEventListener("abort", () => b(abortError()), { once: true }))]);
        } else await h.ready;
        return await fn();
      } finally {
        if ( --count === 0 && hold ) { hold.free(); hold = null; }   // a request still queued gets the lock and frees it at once
      }
    },
    get held() { return count > 0; }
  };
}
