// moinen-assets: the environment over Foundry v14 and browser globals. With index.mjs and assets-app.mjs the only files that
// touch them; node tests build the same shape from fakes.
//   fetch, caches (Cache Storage: secure contexts only), locks (navigator.locks), route(path) (getRoute: a routePrefix
//   host), persist() (navigator.storage.persist: the cache survives storage pressure; owner D2), persisted(), estimate(),
//   isGM(), lang(), loader.readBlob / loader.readFile (cached blobs / a whole file's blobs read + hashed in a worker, reader.mjs;
//   none without Cache Storage / Worker)
import { createWorkerReader } from "./reader.mjs";
import { CACHE_NAME } from "./store.mjs";

/** The Foundry / browser environment (call after "init"). */
export function foundryEnv() {
  const storage = globalThis.navigator?.storage;
  const caches = globalThis.isSecureContext && globalThis.caches ? globalThis.caches : null;
  const reader = caches ? createWorkerReader({ Worker: globalThis.Worker, url: new URL("./read-worker.mjs", import.meta.url), cacheName: CACHE_NAME,
    log: (m) => console.log(`moinen-assets | ${m}`) }) : null;
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    caches,
    locks: globalThis.navigator?.locks ?? null,
    secure: !!globalThis.isSecureContext && !!globalThis.crypto?.subtle,
    route: (p) => foundry.utils.getRoute(p),
    persist: async () => { try { return (await storage?.persisted?.()) || ((await storage?.persist?.()) ?? false); } catch { return false; } },
    persisted: async () => { try { return (await storage?.persisted?.()) ?? null; } catch { return null; } },
    estimate: async () => { try { return (await storage?.estimate?.()) ?? null; } catch { return null; } },
    isGM: () => !!game.user?.isGM,
    lang: () => game.i18n?.lang ?? "en",
    log: (m) => console.log(`moinen-assets | ${m}`),
    warn: (m) => console.warn(`moinen-assets | ${m}`),
    loader: reader ? { readBlob: reader.read, readFile: reader.readFile, writeBlob: reader.writeBlob, hasher: () => reader.hasher() } : {}
  };
}
