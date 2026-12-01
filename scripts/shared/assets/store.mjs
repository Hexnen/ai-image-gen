// moinen-assets: the browser's hash-addressed cache (Cache Storage "moinen-assets", key = the blob's sha256; manifest.mjs
// cacheKey). Every entry is one blob <= CHUNK_MAX, so it also fits where one 669 MB entry was refused (the app's browser
// pane, depth/engine.mjs). Only verified bytes are put; a read is checked again by the loader (size + sha256) and a bad
// entry is deleted. The Cache API object is passed in (`caches` in a browser, a fake in node).
import { cacheKey, shaOfKey } from "./manifest.mjs";

export const CACHE_NAME = "moinen-assets";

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
