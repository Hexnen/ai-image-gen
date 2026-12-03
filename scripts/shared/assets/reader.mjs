// moinen-assets: cached blobs read and hashed OFF the page's main thread (2026-12-03, owner: the last ~0.1-0.2 s hitches while
// a model loads). Each <= 95 MB blob of a model read from the cache cost the page one ~140 ms task (lane 20, harness suite
// aig-stall-prof, DA2 Large: seven in a row): WebCrypto's digest first copies its whole input on the calling thread (~70 ms),
// reading the Response body into an ArrayBuffer took ~45 ms more. read-worker.mjs does both (store.mjs readBlob, the same
// function the page runs) and hands the bytes over (moved, not copied); the page only copies them into the file's buffer.
//   const R = createWorkerReader({ Worker, url: new URL("./read-worker.mjs", import.meta.url), cacheName });
//   await R.read(sha, { bytes, verify })   -> {bytes, hex} | null (as readBlob); rejects (code "readWorker") when the worker
//                                             cannot answer: the caller reads on the page instead (loader.mjs)
//   await R.readFile(parts, { verify })    -> {bytes, parts} (as store.mjs readFileBlobs: a whole file's blobs into one buffer
//                                             made in the worker, 2026-12-03: the page then neither allocates nor copies it)
// The download side (2026-12-03: on the page each 95 MB blob of a first download was a 430-500 ms task: WebCrypto's input copy,
// the cache entry's Response and Cache.put; lane 20, aig-stall-prof download):
//   await R.writeBlob(bytes, { sha })      -> {hex, stored}: the bytes go over in slices of at most `slice` bytes (copied, one
//                                             page task each), the worker hashes them and puts them in the cache (store.mjs
//                                             writeBlob: only when `sha` is null or equals their sha256)
//   const h = R.hasher()                   a whole-file sha256 made in the worker: h.update(piece) (copied over, not awaited),
//                                             await h.hex(); null when the worker is broken (the caller hashes here)
// A worker that fails once (no module workers, a script error, a crash) is not started again in this page. The worker ends
// `idleMs` after its last read. Pure over the injected Worker constructor and timers (node-tested with a fake).
const fail = (msg) => Object.assign(new Error(msg), { code: "readWorker" });

/** Largest slice of a blob copied to the worker in one page task (writeBlob). */
export const WRITE_SLICE = 8 * 2 ** 20;

/**
 * -> {read(sha, {bytes, verify}), readFile(parts, {verify}), writeBlob(bytes, {sha}), hasher(), stop(), broken()} or null when
 * there is no Worker / url here.
 */
export function createWorkerReader({ Worker: W, url, cacheName, idleMs = 15_000, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t), log = null } = {}) {
  if ( typeof W !== "function" || !url ) return null;
  let w = null, seq = 0, idle = null, broken = false, open = 0, wseq = 0;   // open: hashers / writes the worker holds state for
  const pending = new Map();
  const end = () => {
    if ( idle ) clearTimer(idle);
    idle = null;
    try { w?.terminate?.(); } catch { /* gone */ }
    w = null;
  };
  const settle = () => {   // nothing asked and no hasher / write open: end the worker after idleMs
    if ( pending.size || open || !w ) return;
    if ( idle ) clearTimer(idle);
    idle = setTimer(end, idleMs);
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
      if ( d.ok && p.raw ) p.resolve(d.r);
      else if ( d.ok ) p.resolve(d.r?.parts ? { bytes: new Uint8Array(d.r.buf), parts: d.r.parts } : d.r ? { bytes: new Uint8Array(d.r.buf, d.r.off, d.r.len), hex: d.r.hex } : null);
      else p.reject(fail(d.error ?? "read failed"));
      settle();
    };
    me.onerror = (ev) => { ev?.preventDefault?.(); if ( me === w ) breakDown(ev?.message || "worker error"); };
    me.onmessageerror = () => { if ( me === w ) breakDown("message error"); };
    w = me;
  };
  const ask = (msg, transfer = [], raw = false) => {   // raw: the worker's answer as it is (writes, hashes)
    if ( broken ) return Promise.reject(fail("read worker unavailable"));
    return new Promise((resolve, reject) => {
      try { if ( !w ) start(); } catch (e) { breakDown(e?.message ?? String(e)); reject(fail("no read worker")); return; }
      if ( idle ) clearTimer(idle);
      idle = null;
      const id = ++seq;
      pending.set(id, { resolve, reject, raw });
      try { w.postMessage({ id, ...msg, cacheName }, transfer); }
      catch (e) { pending.delete(id); breakDown(e?.message ?? String(e)); reject(fail("post failed")); }
    });
  };
  return {
    read: (sha, { bytes, verify = true } = {}) => ask({ sha, bytes, verify }),
    readFile: (parts, { verify = true } = {}) => ask({ parts: parts.map((p) => ({ sha: p.sha, bytes: p.bytes })), verify }),
    async writeBlob(bytes, { sha = null, slice = WRITE_SLICE } = {}) {
      const wid = ++wseq;
      open++;
      try {
        for ( let at = 0; at < bytes.byteLength || at === 0; at += slice ) {
          const part = bytes.slice(at, at + slice);
          await ask({ op: "put", wid, at, total: bytes.byteLength, part: part.buffer }, [part.buffer], true);
          if ( at + slice >= bytes.byteLength ) break;
        }
        return await ask({ op: "write", wid, sha }, [], true);
      } finally { open--; settle(); }
    },
    hasher({ slice = WRITE_SLICE } = {}) {
      if ( broken ) return null;
      const hid = ++wseq;
      const sent = [];
      let acc = null, n = 0, ended = false;   // network pieces are small: gathered here, sent `slice` bytes at a time
      open++;
      const close = () => { if ( !ended ) { ended = true; open--; settle(); } };
      const flush = () => {
        if ( !n ) return;
        const part = n === acc.byteLength ? acc : acc.slice(0, n);
        const p = ask({ op: "hash", hid, part: part.buffer }, [part.buffer], true);
        p.catch(() => {});   // seen by hex()
        sent.push(p);
        acc = null; n = 0;
      };
      return {
        update(piece) {
          for ( let at = 0; at < piece.byteLength; ) {
            acc ??= new Uint8Array(slice);
            const k = Math.min(slice - n, piece.byteLength - at);
            acc.set(piece.subarray(at, at + k), n);
            n += k; at += k;
            if ( n === slice ) flush();
          }
          return this;
        },
        async hex() {
          try { flush(); await Promise.all(sent); return await ask({ op: "hash", hid, end: true }, [], true); } finally { close(); }
        }
      };
    },
    stop: end,
    broken: () => broken
  };
}
