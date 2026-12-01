// moinen-assets: the page singleton (pure over an injected environment, node-tested). One store, one lock set, one GPU lock,
// one loader per page, shared by every module that carries a copy of the library (index.mjs picks the copy that builds it).
//   const P = createPage(env);  const A = P.module("moinens-ai-gen");  await A.load("toonout", {...});
import { manifestProblems, LOADABLE } from "./manifest.mjs";
import { createStore } from "./store.mjs";
import { locksOf, createGpuLock } from "./locks.mjs";
import { createLoader } from "./loader.mjs";

const err = (msg, props) => Object.assign(new Error(msg), props);

/**
 * env: {fetch, caches, locks, route(path), persist(), persisted(), isGM(), log(msg), warn(msg), secure, loader?: {overrides}}
 */
export function createPage(env) {
  const log = env.log ?? (() => {});
  const store = createStore(env.caches, { log });
  const locks = locksOf(env.locks);
  const gpu = createGpuLock(locks);
  const loader = createLoader({ store, locks, fetch: env.fetch, route: env.route, persist: env.persist, log, ...(env.loader ?? {}) });
  const modules = new Map();

  /** The handle of one consumer module (its assets.json at the module root, or `manifest` given inline). */
  function module(moduleId, { manifest = "assets.json" } = {}) {
    if ( modules.has(moduleId) ) return modules.get(moduleId);
    let parsed = typeof manifest === "object" ? Promise.resolve(manifest) : null;
    const read = async () => {
      parsed ??= (async () => {
        const r = await env.fetch(env.route(`modules/${moduleId}/${manifest}`), { cache: "no-cache" });
        if ( !r.ok ) throw err(`${moduleId}: ${manifest}: HTTP ${r.status}`, { code: "manifest" });
        return r.json();
      })();
      let m;
      try { m = await parsed; } catch (e) { parsed = null; throw e; }
      const bad = manifestProblems(m);
      if ( bad.length ) { parsed = null; throw err(`${moduleId}: ${manifest}: ${bad.join("; ")}`, { code: "manifest" }); }
      return m;
    };
    const asset = async (id) => {
      const a = (await read()).assets.find((x) => x.id === id);
      if ( !a ) throw err(`${moduleId}: no asset "${id}" in its manifest`, { code: "manifest" });
      return a;
    };
    const loadable = async (id) => {
      const a = await asset(id);
      if ( !LOADABLE.includes(a.kind) ) throw err(`${a.id}: kind "${a.kind}" is never loaded in a browser`, { code: "badRequest" });
      return a;
    };
    const h = {
      moduleId,
      manifest: read,
      asset,
      /** Map(name -> Uint8Array). A remote source only for a GM (allowSource is dropped for anyone else). */
      load: async (id, opts = {}) => loader.load(await loadable(id), { ...opts, allowSource: !!opts.allowSource && !!env.isGM?.() }),
      available: async (id) => loader.available(await loadable(id)),
      /** {source, reachable, browser: {blobs, cached, bytes, total, inMemory}} */
      state: async (id, { fresh = false } = {}) => {
        const a = await asset(id);
        if ( !LOADABLE.includes(a.kind) ) return { source: null, reachable: null, browser: null };
        return { ...(await loader.sourceState(a, { fresh })), browser: await loader.browserState(a) };
      },
      forget: async (id) => loader.forget(await asset(id))
    };
    modules.set(moduleId, h);
    return h;
  }

  /** Every asset of every registered module: [{moduleId, asset}] (unreadable manifests are skipped and logged). */
  async function allAssets() {
    const out = [];
    for ( const h of modules.values() ) {
      try { for ( const a of (await h.manifest()).assets ) out.push({ moduleId: h.moduleId, asset: a }); }
      catch (e) { env.warn?.(e?.message ?? String(e)); }
    }
    return out;
  }

  /** Remove cached blobs that no registered asset uses -> number removed. */
  const prune = async () => loader.prune((await allAssets()).filter((x) => LOADABLE.includes(x.asset.kind)).map((x) => x.asset));

  return { env, store, locks, gpu, loader, modules, module, allAssets, prune, stats: loader.stats };
}
