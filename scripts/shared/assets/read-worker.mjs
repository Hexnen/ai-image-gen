// moinen-assets: the worker of reader.mjs (a module worker, started by foundry-io.mjs). Reads one cached blob and hashes it
// with the page's own function (store.mjs readBlob), then hands the bytes back (moved, not copied).
// in:  {id, sha, bytes, verify, cacheName}                  one blob
//      {id, parts: [{sha, bytes}], verify, cacheName}      a whole file's blobs into one buffer (store.mjs readFileBlobs)
// out: {id, ok: true, r: null | {buf, off, len, hex}}      one blob
//      {id, ok: true, r: {buf, parts: [{found, size, hex}]}}  a file (its buffer moved too)
//      | {id, ok: false, error}
// The download side (reader.mjs writeBlob / hasher, 2026-12-03):
// in:  {id, op: "put", wid, at, total, part}                a slice of a blob to write (part: ArrayBuffer, moved here)
//      {id, op: "write", wid, sha, cacheName}               -> {hex, stored} (store.mjs writeBlob: kept only when it matches)
//      {id, op: "hash", hid, part | end: true}              a whole-file sha256: a piece (moved here) -> true; end -> hex
// No Cache Storage in this worker = an error (never a miss: a miss would send the loader to the network).
import { createStore, readBlob, readFileBlobs, writeBlob } from "./store.mjs";
import { createSha256 } from "./bytes.mjs";

const stores = new Map();
const writes = new Map();   // wid -> Uint8Array being filled
const hashers = new Map();  // hid -> createSha256()

self.onmessage = async (ev) => {
  const { id, sha, bytes, verify, cacheName, parts, op } = ev.data ?? {};
  try {
    if ( op === "hash" ) {
      const { hid, part, end } = ev.data;
      if ( !hashers.has(hid) ) hashers.set(hid, createSha256());
      if ( part ) hashers.get(hid).update(new Uint8Array(part));
      if ( end ) { const hex = hashers.get(hid).hex(); hashers.delete(hid); self.postMessage({ id, ok: true, r: hex }); return; }
      self.postMessage({ id, ok: true, r: true });
      return;
    }
    if ( op === "put" ) {
      const { wid, at, total, part } = ev.data;
      if ( !writes.has(wid) || at === 0 ) writes.set(wid, new Uint8Array(total));
      writes.get(wid).set(new Uint8Array(part), at);
      self.postMessage({ id, ok: true, r: true });
      return;
    }
    if ( !self.caches?.open ) throw new Error("no Cache Storage in the worker");
    if ( !stores.has(cacheName) ) stores.set(cacheName, createStore(self.caches, { name: cacheName }));
    if ( op === "write" ) {
      const b = writes.get(ev.data.wid);
      writes.delete(ev.data.wid);
      if ( !b ) throw new Error("write: no bytes sent");
      self.postMessage({ id, ok: true, r: await writeBlob(stores.get(cacheName), b, { sha }) });
      return;
    }
    if ( parts ) {
      const f = await readFileBlobs(stores.get(cacheName), parts, { verify });
      self.postMessage({ id, ok: true, r: { buf: f.bytes.buffer, parts: f.parts } }, [f.bytes.buffer]);
      return;
    }
    const r = await readBlob(stores.get(cacheName), sha, { bytes, verify });
    if ( !r ) { self.postMessage({ id, ok: true, r: null }); return; }
    const b = r.bytes;
    self.postMessage({ id, ok: true, r: { buf: b.buffer, off: b.byteOffset, len: b.byteLength, hex: r.hex } }, [b.buffer]);
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
