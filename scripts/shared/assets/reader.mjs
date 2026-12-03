// moinen-assets: cached blobs read and hashed OFF the page's main thread (2026-12-03, owner: the last ~0.1-0.2 s hitches while
// a model loads). Each <= 95 MB blob of a model read from the cache cost the page one ~140 ms task (lane 20, harness suite
// aig-stall-prof, DA2 Large: seven in a row): WebCrypto's digest first copies its whole input on the calling thread (~70 ms),
// reading the Response body into an ArrayBuffer took ~45 ms more. read-worker.mjs does both (store.mjs readBlob, the same
// function the page runs) and hands the bytes over (moved, not copied); the page only copies them into the file's buffer.
//   const R = createWorkerReader({ Worker, url: new URL("./read-worker.mjs", import.meta.url), cacheName });
//   await R.read(sha, { bytes, verify })   -> {bytes, hex} | null (as readBlob); rejects (code "readWorker") when the worker
//                                             cannot answer: the caller reads on the page instead (loader.mjs)
// A worker that fails once (no module workers, a script error, a crash) is not started again in this page. The worker ends
// `idleMs` after its last read. Pure over the injected Worker constructor and timers (node-tested with a fake).
const fail = (msg) => Object.assign(new Error(msg), { code: "readWorker" });

/** -> {read(sha, {bytes, verify}), stop(), broken()} or null when there is no Worker / url here. */
export function createWorkerReader({ Worker: W, url, cacheName, idleMs = 15_000, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t), log = null } = {}) {
  if ( typeof W !== "function" || !url ) return null;
  let w = null, seq = 0, idle = null, broken = false;
  const pending = new Map();
  const end = () => {
    if ( idle ) clearTimer(idle);
    idle = null;
    try { w?.terminate?.(); } catch { /* gone */ }
    w = null;
  };
  const breakDown = (why) => {
    if ( !broken ) log?.(`read worker unavailable (${why}); blobs are read on the page`);
    broken = true;
    const e = fail(why);
    for ( const p of pending.values() ) p.reject(e);
    pending.clear();
    end();
  };
  const start = () => {
    const me = new W(url, { type: "module", name: "moinen-assets-read" });
    me.onmessage = (ev) => {
      if ( me !== w ) return;
      const d = ev.data ?? {};
      const p = pending.get(d.id);
      if ( !p ) return;
      pending.delete(d.id);
      if ( d.ok ) p.resolve(d.r ? { bytes: new Uint8Array(d.r.buf, d.r.off, d.r.len), hex: d.r.hex } : null);
      else p.reject(fail(d.error ?? "read failed"));
      if ( !pending.size ) idle = setTimer(end, idleMs);
    };
    me.onerror = (ev) => { ev?.preventDefault?.(); if ( me === w ) breakDown(ev?.message || "worker error"); };
    me.onmessageerror = () => { if ( me === w ) breakDown("message error"); };
    w = me;
  };
  return {
    read(sha, { bytes, verify = true } = {}) {
      if ( broken ) return Promise.reject(fail("read worker unavailable"));
      return new Promise((resolve, reject) => {
        try { if ( !w ) start(); } catch (e) { breakDown(e?.message ?? String(e)); reject(fail("no read worker")); return; }
        if ( idle ) clearTimer(idle);
        idle = null;
        const id = ++seq;
        pending.set(id, { resolve, reject });
        try { w.postMessage({ id, sha, bytes, verify, cacheName }); }
        catch (e) { pending.delete(id); breakDown(e?.message ?? String(e)); reject(fail("post failed")); }
      });
    },
    stop: end,
    broken: () => broken
  };
}
