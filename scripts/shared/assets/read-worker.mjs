// moinen-assets: the worker of reader.mjs (a module worker, started by foundry-io.mjs). Reads one cached blob and hashes it
// with the page's own function (store.mjs readBlob), then hands the bytes back (moved, not copied).
// in:  {id, sha, bytes, verify, cacheName}
// out: {id, ok: true, r: null | {buf, off, len, hex}} | {id, ok: false, error}
// No Cache Storage in this worker = an error (never a miss: a miss would send the loader to the network).
import { createStore, readBlob } from "./store.mjs";

const stores = new Map();

self.onmessage = async (ev) => {
  const { id, sha, bytes, verify, cacheName } = ev.data ?? {};
  try {
    if ( !self.caches?.open ) throw new Error("no Cache Storage in the worker");
    if ( !stores.has(cacheName) ) stores.set(cacheName, createStore(self.caches, { name: cacheName }));
    const r = await readBlob(stores.get(cacheName), sha, { bytes, verify });
    if ( !r ) { self.postMessage({ id, ok: true, r: null }); return; }
    const b = r.bytes;
    self.postMessage({ id, ok: true, r: { buf: b.buffer, off: b.byteOffset, len: b.byteLength, hex: r.hex } }, [b.buffer]);
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
