// moinen-assets: the browser's hash-addressed cache (Cache Storage "moinen-assets", key = the blob's sha256; manifest.mjs
// cacheKey). Every entry is one blob <= CHUNK_MAX, so it also fits where one 669 MB entry was refused (the app's browser
// pane, depth/engine.mjs). Only verified bytes are put; a read is checked again by the loader (size + sha256) and a bad
// entry is deleted. The Cache API object is passed in (`caches` in a browser, a fake in node).
// Derived files (manifest.mjs) also keep a small JSON index entry per file (indexKey(file sha256) -> {bytes, chunks}),
// written only after the whole file matched its sha256.
import { cacheKey, shaOfKey, indexKey, shaOfIndexKey } from "./manifest.mjs";
import { sha256hex } from "./bytes.mjs";

export const CACHE_NAME = "moinen-assets";

/**
 * The loader's read of one cached blob: its bytes and, when `verify` and the byte count is `bytes`, their sha256 (hex; else
 * null: a wrong size is rejected without hashing it). null = not cached. The same function runs on the page (loader.mjs) and
 * in read-worker.mjs (reader.mjs: off the page's main thread).
 */
export async function readBlob(store, sha, { bytes, verify = true, digest = sha256hex } = {}) {
  const b = await store.get(sha);
  if ( !b ) return null;
  return { bytes: b, hex: verify && b.byteLength === bytes ? await digest(b) : null };
}

/**
 * The loader's read of a whole file's cached blobs into ONE buffer (2026-12-03: read-worker.mjs does this off the page, so the
 * page neither allocates nor copies a model's hundreds of MB: one 95 MB blob copied on the page was a 35-92 ms task).
 * parts [{sha, bytes}] in file order -> {bytes: Uint8Array of the whole file (a part that is missing or of another size is
 * left zero), parts: [{found, size, hex}]} (hex: sha256 of a part of the right size when `verify`, else null).
 */
export async function readFileBlobs(store, parts, { verify = true, digest = sha256hex } = {}) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.bytes, 0));
  const got = [];
  let at = 0;
  for ( const p of parts ) {
    const b = await store.get(p.sha);
    if ( !b ) got.push({ found: false, size: 0, hex: null });
    else if ( b.byteLength !== p.bytes ) got.push({ found: true, size: b.byteLength, hex: null });
    else { out.set(b, at); got.push({ found: true, size: b.byteLength, hex: verify ? await digest(b) : null }); }
    at += p.bytes;
  }
  return { bytes: out, parts: got };
}

/**
 * The loader's write of downloaded bytes: their sha256 and, when `sha` is null or equals it, the bytes put in the cache under it
 * (only checked bytes are kept). The same function runs on the page (loader.mjs) and in read-worker.mjs. -> {hex, stored}
 */
export async function writeBlob(store, bytes, { sha = null, digest = sha256hex } = {}) {
  const hex = await digest(bytes);
  return { hex, stored: !sha || hex === sha ? await store.put(hex, bytes) : false };
}

/** A store over a CacheStorage (or null = no cache here: every read misses, every write is skipped). */
export function createStore(cacheStorage, { name = CACHE_NAME, log = null } = {}) {
  let opened = null;
  const box = () => {
    if ( !cacheStorage?.open ) return Promise.resolve(null);
    return (opened ??= cacheStorage.open(name).catch((e) => { opened = null; log?.(`cache open failed: ${e?.message ?? e}`); return null; }));
  };
  return {
    available: !!cacheStorage?.open,
    /** the cached bytes of a blob, or null */
    async get(sha) {
      try {
        const c = await box();
        const r = c && await c.match(cacheKey(sha));
        return r ? new Uint8Array(await r.arrayBuffer()) : null;
      } catch (e) { log?.(`cache read ${sha.slice(0, 12)} failed: ${e?.message ?? e}`); return null; }
    },
    /** is a blob cached? (no body read) */
    async has(sha) {
      try { const c = await box(); return !!(c && await c.match(cacheKey(sha))); } catch { return false; }
    },
    /** keep verified bytes -> true when stored (quota or a refused entry -> false, never throws) */
    async put(sha, bytes) {
      try {
        const c = await box();
        if ( !c ) return false;
        await c.put(cacheKey(sha), new Response(bytes, { headers: { "content-type": "application/octet-stream", "content-length": String(bytes.byteLength) } }));
        return true;
      } catch (e) { log?.(`cache write ${sha.slice(0, 12)} refused: ${e?.message ?? e}`); return false; }
    },
    async delete(sha) {
      try { const c = await box(); return !!(c && await c.delete(cacheKey(sha))); } catch { return false; }
    },
    /** a derived file's index {bytes, chunks} or null (unreadable JSON = null; the loader checks the shape) */
    async getIndex(sha) {
      try {
        const c = await box();
        const r = c && await c.match(indexKey(sha));
        return r ? JSON.parse(await r.text()) : null;
      } catch (e) { log?.(`index read ${sha.slice(0, 12)} failed: ${e?.message ?? e}`); return null; }
    },
    async putIndex(sha, idx) {
      try {
        const c = await box();
        if ( !c ) return false;
        await c.put(indexKey(sha), new Response(JSON.stringify(idx), { headers: { "content-type": "application/json" } }));
        return true;
      } catch (e) { log?.(`index write ${sha.slice(0, 12)} refused: ${e?.message ?? e}`); return false; }
    },
    async deleteIndex(sha) {
      try { const c = await box(); return !!(c && await c.delete(indexKey(sha))); } catch { return false; }
    },
    /** file sha256 of every index entry */
    async indexKeys() {
      try {
        const c = await box();
        if ( !c ) return [];
        return (await c.keys()).map((r) => shaOfIndexKey(r.url ?? r)).filter(Boolean);
      } catch { return []; }
    },
    /** sha256 of every cached blob */
    async keys() {
      try {
        const c = await box();
        if ( !c ) return [];
        return (await c.keys()).map((r) => shaOfKey(r.url ?? r)).filter(Boolean);
      } catch { return []; }
    }
  };
}
