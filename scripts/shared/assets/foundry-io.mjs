// moinen-assets: the environment over Foundry v14 and browser globals. With index.mjs and assets-app.mjs the only files that
// touch them; node tests build the same shape from fakes.
//   fetch, caches (Cache Storage: secure contexts only), locks (navigator.locks), route(path) (getRoute: a routePrefix
//   host), persist() (navigator.storage.persist: the cache survives storage pressure; owner D2), persisted(), estimate(),
//   isGM(), lang()

/** The Foundry / browser environment (call after "init"). */
export function foundryEnv() {
  const storage = globalThis.navigator?.storage;
  return {
    fetch: (url, init) => globalThis.fetch(url, init),
    caches: globalThis.isSecureContext && globalThis.caches ? globalThis.caches : null,
    locks: globalThis.navigator?.locks ?? null,
    secure: !!globalThis.isSecureContext && !!globalThis.crypto?.subtle,
    route: (p) => foundry.utils.getRoute(p),
    persist: async () => { try { return (await storage?.persisted?.()) || ((await storage?.persist?.()) ?? false); } catch { return false; } },
    persisted: async () => { try { return (await storage?.persisted?.()) ?? null; } catch { return null; } },
    estimate: async () => { try { return (await storage?.estimate?.()) ?? null; } catch { return null; } },
    isGM: () => !!game.user?.isGM,
    lang: () => game.i18n?.lang ?? "en",
    log: (m) => console.log(`moinen-assets | ${m}`),
    warn: (m) => console.warn(`moinen-assets | ${m}`)
  };
}
