// moinen-assets: the loader (pure logic over an injected environment, node-tested with fakes). Load order of every blob:
//   (1) page memory      the files of an asset stay in this page for `keepMs` after their last use (a batch of cutouts reads
//                        the 455 MB once), then only the cache holds them
//   (2) browser cache    Cache Storage by sha256 (store.mjs), persistent storage requested (navigator.storage.persist);
//                        size + sha256 checked on every read, a bad entry is deleted and fetched again
//   (3) an older copy    optional per load (`adopt`): a copy the caller still keeps elsewhere (transformers.js's own
//                        "transformers-cache"); checked exactly like a download, used only when it matches, no network
//   (4) the source       the asset's source (manifest.mjs): an export already on the Foundry server (same origin, no
//                        internet), or a remote URL (Hugging Face, pinned revision) that is used only when the caller
//                        passes allowSource AND confirmSource() says yes (the GM, after a dialog with the size)
// Whole files stream in and are cut into their blobs on the way; before a blob goes to the cache its byte count and sha256
// are checked. A file with derived chunks (manifest.mjs: only its whole sha256 is known) is hashed whole while it streams,
// and only after it matched is it cut, cached and indexed. A failed fetch (network, HTTP 5xx, short body, wrong hash) is
// retried with a growing pause (retryMs); a 404 is not. The network part runs under the asset's Web Lock, so two tabs never
// download the same asset together: the second waits, then reads what the first one cached. (Owner D2, 2026-12-01: no
// server storage tier; a later one would be one more layer between (3) and (4).)
import { blobsOf, assetBytes, sourceUrl, isDerived, indexFits } from "./manifest.mjs";
import { sha256hex, streamParts, createSha256 } from "./bytes.mjs";
import { assetLock, withLock } from "./locks.mjs";
import { readBlob, writeBlob } from "./store.mjs";

export const RETRY_MS = Object.freeze([1000, 3000, 9000]);
/**
 * Largest piece of a cached blob copied into its file's buffer in one page task (bytes). 2026-12-03 (ai-gen "all models without
 * hitches", lane 20, harness aig-stall-prof): one 95 MB blob copied in one go was a 35-92 ms task (fresh pages fault in on the
 * first write), seven in a row for DA2 Large. 8 MB is a few ms; the page draws between the pieces (env.pause).
 */
export const COPY_SLICE = 8 * 2 ** 20;

/** The next task (the page may draw in between): scheduler.yield where there is one, else a 0 ms timer. */
const nextTask = () => (globalThis.scheduler?.yield ? globalThis.scheduler.yield() : new Promise((r) => setTimeout(r, 0)));
/** A whole buffer of its own (byteOffset 0, exact length): a cached blob that is its file can BE the file (no copy). */
const ownBuffer = (u8) => u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength;
export const KEEP_MS = 120_000;
export const STATE_MS = 30_000;

const err = (msg, props) => Object.assign(new Error(msg), props);
const isAbort = (e) => e?.name === "AbortError";
const abortError = () => err("Cancelled.", { name: "AbortError" });

/**
 * env: {
 *   store, locks, fetch(url, init), route(path) (server paths -> URL), persist() -> Promise<bool> (optional),
 *   sleep(ms), setTimer(fn, ms), clearTimer(t), now(), log(msg), retryMs, keepMs, stateMs, verifyCache (default true),
 *   pause() -> Promise (between the COPY_SLICE pieces of a cached blob's copy; default: the next task), copySlice (default COPY_SLICE),
 *   digest (default sha256hex), readBlob(sha, {bytes, verify}) -> {bytes, hex} | null (optional: a cached blob read and
 *   hashed off this thread, reader.mjs; a rejection falls back to the read here),
 *   writeBlob(bytes, {sha}) -> {hex, stored} (optional: downloaded bytes hashed and cached off this thread, reader.mjs;
 *   a rejection falls back to digest + put here), hasher() -> {update(v), hex() -> Promise} | null (optional: the whole-file
 *   sha256 of a derived file made off this thread; null or a rejected hex() = hashed here)
 * }
 */
export function createLoader(env) {
  const E = {
    retryMs: RETRY_MS, keepMs: KEEP_MS, stateMs: STATE_MS, verifyCache: true, digest: sha256hex, route: (p) => `/${p}`, pause: nextTask, copySlice: COPY_SLICE,
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)), setTimer: (fn, ms) => { const t = setTimeout(fn, ms); t?.unref?.(); return t; }, clearTimer: (t) => clearTimeout(t),
    now: () => Date.now(), log: () => {}, persist: null, ...env
  };
  /** bytes per origin (memory / cache / server / remote / adopted), rejected cache entries, retries, requests */
  const stats = { memory: 0, cache: 0, server: 0, remote: 0, adopted: 0, streamed: 0, rejected: 0, retries: 0, requests: 0, loads: 0, persisted: null };
  const memory = new Map();   // "id@version" -> {files: Map(name -> Uint8Array), timer}
  const inflight = new Map(); // "id@version" -> Promise (one load per asset per page at a time)
  const states = new Map();   // "id@version" -> {at, value}
  const keyOf = (a) => `${a.id}@${a.version}`;
  let persistAsked = null;
  const askPersist = () => (persistAsked ??= Promise.resolve().then(() => E.persist?.()).then((v) => { stats.persisted = v ?? null; return v; }, () => null));

  /** Downloaded bytes: their sha256 and, when `want` is null or equals it, a cache entry (store.mjs writeBlob); off this
   *  thread through env.writeBlob when there is one (2026-12-03: a 95 MB blob was a 430-500 ms page task here). -> hex */
  async function keep(view, want = null) {
    if ( E.writeBlob ) {
      try { return (await E.writeBlob(view, { sha: want })).hex; } catch (e) { E.log(`write in the worker failed (${e?.message ?? e}); here`); }
    }
    return (await writeBlob(E.store, view, { sha: want, digest: E.digest })).hex;
  }

  /** One cached blob and its sha256 (store.mjs readBlob): off this thread through env.readBlob (reader.mjs) when there is
      one, else (or when it cannot answer) here. -> {bytes, hex} | null */
  const readCached = async (sha, o) => {
    if ( E.readBlob ) {
      try { return await E.readBlob(sha, o); } catch (e) { E.log(`${sha.slice(0, 12)}: ${e?.message ?? e}; read on the page`); }
    }
    return readBlob(E.store, sha, { ...o, digest: E.digest });
  };

  const touch = (a, keepMs) => {
    const m = memory.get(keyOf(a));
    if ( !m ) return;
    if ( m.timer ) E.clearTimer(m.timer);
    m.timer = null;
    if ( keepMs > 0 ) m.timer = E.setTimer(() => { memory.delete(keyOf(a)); E.log(`${keyOf(a)}: dropped from page memory (idle)`); }, keepMs);
    else memory.delete(keyOf(a));
  };

  /** Index entries of the derived files of an asset (Map file sha256 -> {bytes, chunks}); a malformed entry is deleted. */
  async function indexesOf(a, names = null) {
    const out = new Map();
    for ( const f of a.files ) {
      if ( (names && !names.includes(f.name)) || !isDerived(f) ) continue;
      const idx = await E.store.getIndex(f.sha256);
      if ( idx && indexFits(f, idx) ) out.set(f.sha256, idx);
      else if ( idx ) {
        stats.rejected++;
        E.log(`${keyOf(a)}/${f.name}: chunk index rejected (malformed); deleted`);
        await E.store.deleteIndex(f.sha256);
      }
    }
    return out;
  }
  /** blobsOf with derived files resolved through their index entries (placeholders with sha256 null where there is none). */
  const resolvedBlobs = async (a, names = null) => blobsOf(a, names, await indexesOf(a, names));

  /** Is the source reachable? {source: "server"|"remote", reachable: bool|null}; a server source is asked with a HEAD
      (memo stateMs; B12: no 1.46 MB body every 30 s), a remote one is never contacted for this. */
  async function sourceState(a, { fresh = false } = {}) {
    const k = keyOf(a), m = states.get(k);
    if ( !fresh && m && E.now() - m.at < E.stateMs ) return m.value;
    const src = sourceUrl(a, a.files[0].name, E.route);
    let value;
    if ( !src ) value = { source: null, reachable: false };
    else if ( src.remote ) value = { source: "remote", reachable: null };
    else {
      let ok = false;
      try { ok = (await E.fetch(src.url, { method: "HEAD", cache: "no-cache" })).ok; } catch { ok = false; }
      value = { source: "server", reachable: ok };
    }
    states.set(k, { at: E.now(), value });
    return value;
  }

  /** What this browser holds: {blobs, cached, bytes, total, inMemory}. */
  async function browserState(a) {
    const blobs = await resolvedBlobs(a);
    let cached = 0, bytes = 0;
    for ( const b of blobs ) if ( b.sha256 && await E.store.has(b.sha256) ) { cached++; bytes += b.bytes; }
    return { blobs: blobs.length, cached, bytes, total: assetBytes(a), inMemory: memory.has(keyOf(a)) };
  }

  /**
   * Can the asset be loaded here? {ok, from: "memory"|"cache"|"server"|"remote"|null, missing (bytes not in this browser),
   * confirm (a remote download that needs the GM's yes)}.
   */
  async function available(a) {
    if ( memory.has(keyOf(a)) ) return { ok: true, from: "memory", missing: 0, confirm: false };
    const b = await browserState(a);
    if ( b.cached === b.blobs ) return { ok: true, from: "cache", missing: 0, confirm: false };
    const s = await sourceState(a);
    const missing = b.total - b.bytes;
    if ( s.source === "server" ) return { ok: s.reachable, from: s.reachable ? "server" : null, missing, confirm: false };
    if ( s.source === "remote" ) return { ok: true, from: "remote", missing, confirm: true };
    return { ok: false, from: null, missing, confirm: false };
  }

  /**
   * Load the files of an asset (all, or `files`: [name]) -> Map(name -> Uint8Array, byteOffset 0, exact length).
   * opts: onProgress({loaded, total, unit: "bytes"}), onStage("cache" | "wait" | "download"), signal, keepMs (page memory
   * after the last use; 0 = do not keep), allowSource (a remote source may be used at all), confirmSource({bytes, asset})
   * -> Promise<bool> (asked before a remote download; no answer = no download), adopt(fileName, asset) -> Promise<Response
   * | Uint8Array | null> (an older copy offered before the source; checked like a download, ignored when it differs),
   * onAdopted(fileName, ok, error?) (after each offered copy: the caller may drop its old entry).
   */
  async function load(a, opts = {}) {
    const k = keyOf(a);
    while ( inflight.has(k) ) await inflight.get(k).catch(() => {});
    const p = loadNow(a, opts);
    inflight.set(k, p);
    try { return await p; } finally { if ( inflight.get(k) === p ) inflight.delete(k); }
  }

  async function loadNow(a, { files = null, onProgress, onStage, signal, keepMs = E.keepMs, allowSource = false, confirmSource = null, adopt = null, onAdopted = null } = {}) {
    stats.loads++;
    const names = files ?? a.files.map((f) => f.name);
    const want = a.files.filter((f) => names.includes(f.name));
    if ( want.length !== names.length ) throw err(`${a.id}: unknown file(s) ${names.filter((n) => !want.some((f) => f.name === n)).join(", ")}`, { code: "badRequest" });
    const total = assetBytes(a, names);
    const mem = memory.get(keyOf(a))?.files ?? new Map();
    const out = new Map();
    for ( const f of want ) if ( mem.has(f.name) ) { out.set(f.name, mem.get(f.name)); stats.memory += f.bytes; }
    const done = new Map();
    const memBytes = want.filter((f) => out.has(f.name)).reduce((n, f) => n + f.bytes, 0);
    const report = () => { let n = memBytes; for ( const v of done.values() ) n += v; onProgress?.({ loaded: Math.min(n, total), total, unit: "bytes" }); };
    report();
    const todo = want.filter((f) => !out.has(f.name));
    if ( todo.length ) {
      // each file's buffer, made when first written (a file read whole in the worker comes with its own: no allocation here)
      const target = new Map();
      const sizes = new Map(todo.map((f) => [f.name, f.bytes]));
      const buf = (name) => { let t = target.get(name); if ( !t ) target.set(name, (t = new Uint8Array(sizes.get(name)))); return t; };
      /** a blob's place in its file's buffer (b.dst: read when written, so a buffer that came from the worker is used) */
      const withDst = (list) => list.map((b) => Object.defineProperty({ ...b }, "dst", { get: () => buf(b.file).subarray(b.offset, b.offset + b.bytes) }));
      /** file -> its blobs in order (cached or pending): the stream of a file is cut at these offsets */
      const byFile = new Map();
      const setBlobs = (list) => { for ( const b of list ) { if ( !byFile.has(b.file) ) byFile.set(b.file, []); byFile.get(b.file).push(b); } };
      const blobs = withDst(await resolvedBlobs(a, todo.map((f) => f.name)));
      setBlobs(blobs);
      const pending = new Set(blobs);
      const tagOf = (b) => `${keyOf(a)}/${b.file}${b.index >= 0 ? `#${b.index}` : ""}`;
      const fromCache = async (b) => {
        if ( !b.sha256 ) return false;   // a derived chunk not known yet (no index)
        const r = await readCached(b.sha256, { bytes: b.bytes, verify: E.verifyCache });
        if ( !r ) return false;
        const { bytes } = r;
        let bad = bytes.byteLength !== b.bytes ? `${bytes.byteLength} bytes, expected ${b.bytes}` : "";
        if ( !bad && E.verifyCache && r.hex !== b.sha256 ) bad = "sha256 differs";
        if ( bad ) {
          stats.rejected++;
          E.log(`${tagOf(b)}: cached copy rejected (${bad}); deleted, fetching again`);
          await E.store.delete(b.sha256);
          return false;
        }
        // a blob that is its whole file becomes the file (no copy); else it is copied in COPY_SLICE pieces, one task each
        if ( b.offset === 0 && b.bytes === sizes.get(b.file) && ownBuffer(bytes) ) target.set(b.file, bytes);
        else {
          const dst = b.dst;
          for ( let at = 0; at < bytes.byteLength; at += E.copySlice ) {
            if ( at ) await E.pause();
            dst.set(bytes.subarray(at, at + E.copySlice), at);
          }
        }
        done.set(b, b.bytes); stats.cache += b.bytes; report();
        return true;
      };
      /** A file's cached blobs read into one buffer off the page (env.readFile) and checked here like fromCache; -> false when
          there is no such reader or it cannot answer (then fromCache per blob). A missing / rejected blob stays pending. */
      const fileFromCache = async (name, parts) => {
        if ( !E.readFile || parts.length < 2 || parts.some((b) => !b.sha256) ) return false;
        let r;
        try { r = await E.readFile(parts.map((b) => ({ sha: b.sha256, bytes: b.bytes })), { verify: E.verifyCache }); }
        catch (e) { E.log(`${keyOf(a)}/${name}: ${e?.message ?? e}; read on the page`); return false; }
        if ( r?.bytes?.byteLength !== sizes.get(name) || r.parts?.length !== parts.length ) return false;
        target.set(name, r.bytes);
        for ( const [i, b] of parts.entries() ) {
          const p = r.parts[i];
          if ( !p.found ) continue;
          let bad = p.size !== b.bytes ? `${p.size} bytes, expected ${b.bytes}` : "";
          if ( !bad && E.verifyCache && p.hex !== b.sha256 ) bad = "sha256 differs";
          if ( bad ) {
            stats.rejected++;
            E.log(`${tagOf(b)}: cached copy rejected (${bad}); deleted, fetching again`);
            await E.store.delete(b.sha256);
            continue;
          }
          pending.delete(b);
          done.set(b, b.bytes); stats.cache += b.bytes;
        }
        report();
        return true;
      };
      onStage?.("cache");
      for ( const [name, parts] of byFile ) {
        if ( signal?.aborted ) throw abortError();
        if ( await fileFromCache(name, parts) ) continue;
        for ( const b of parts ) { if ( signal?.aborted ) throw abortError(); if ( await fromCache(b) ) pending.delete(b); }
      }
      if ( pending.size ) {
        await withLock(E.locks, assetLock(a), async () => {
          // another tab may have cached it while we waited (and written the index of a derived file)
          const unknown = [...new Set([...pending].filter((b) => !b.sha256).map((b) => b.file))];
          if ( unknown.length ) {
            const idx = await indexesOf(a, unknown);
            for ( const f of a.files.filter((x) => unknown.includes(x.name) && idx.has(x.sha256)) ) {
              for ( const b of [...pending] ) if ( b.file === f.name ) { pending.delete(b); done.delete(b); }
              byFile.delete(f.name);
              const fresh = withDst(blobsOf(a, [f.name], idx));
              setBlobs(fresh);
              for ( const b of fresh ) pending.add(b);
            }
          }
          for ( const b of [...pending] ) if ( await fromCache(b) ) pending.delete(b);
          if ( pending.size ) await fetchMissing(a, pending, { byFile, buf, done, report, signal, onStage, allowSource, confirmSource, adopt, onAdopted });
        }, { onWait: () => onStage?.("wait"), signal });
      }
      for ( const f of todo ) out.set(f.name, buf(f.name));
      if ( keepMs > 0 ) {
        const m = memory.get(keyOf(a)) ?? { files: new Map(), timer: null };
        for ( const f of todo ) m.files.set(f.name, out.get(f.name));
        memory.set(keyOf(a), m);
      }
    }
    touch(a, keepMs);
    return out;
  }

  async function retrying(what, fn, signal) {
    for ( let i = 0; ; i++ ) {
      try { return await fn(); } catch (e) {
        if ( isAbort(e) || e?.final || e?.code === "insecure" || i >= E.retryMs.length || signal?.aborted ) throw e;
        stats.retries++;
        E.log(`${what}: ${e?.message ?? e}; retry ${i + 1}/${E.retryMs.length} in ${E.retryMs[i]} ms`);
        await E.sleep(E.retryMs[i]);
      }
    }
  }

  async function fetchMissing(a, pending, { byFile, buf, done, report, signal, onStage, allowSource, confirmSource, adopt, onAdopted }) {
    const tag = (file, b = null) => `${keyOf(a)}/${file}${b && b.index >= 0 ? `#${b.index}` : ""}`;
    const left = () => a.files.filter((f) => byFile.get(f.name)?.some((b) => pending.has(b)));
    const restart = (f) => { for ( const b of byFile.get(f.name) ) if ( pending.has(b) ) done.set(b, 0); report(); };

    /** Stream one whole file from `body` into its target; only checked bytes reach the cache. */
    async function consume(f, body, origin) {
      const parts = byFile.get(f.name);
      restart(f);
      if ( parts.some((b) => !b.sha256) ) {
        // derived chunks, no index yet: hash the whole file as it streams in; cut, cache and index it only when it matches
        const off = E.hasher?.() ?? null;   // off this thread when it can (a 670 MB file is seconds of hashing on the page)
        const h = off ?? createSha256();
        let got = 0;
        await streamParts(body, [{ bytes: f.bytes, dst: buf(f.name) }], {
          signal,
          onData: (v) => h.update(v),
          onBytes: (n) => { got += n; stats.streamed += n; for ( const b of parts ) done.set(b, Math.max(0, Math.min(b.bytes, got - b.offset))); report(); }
        });
        let sha = null;
        if ( off ) { try { sha = await off.hex(); } catch (e) { E.log(`${tag(f.name)}: hash in the worker failed (${e?.message ?? e}); here`); } }
        if ( !off ) sha = h.hex();
        else if ( !sha ) { const again = createSha256(); again.update(buf(f.name)); sha = again.hex(); }   // rare: the worker broke
        if ( sha !== f.sha256 ) throw err(`${tag(f.name)}: sha256 differs from the manifest (got ${sha.slice(0, 12)}, want ${f.sha256.slice(0, 12)})`, { code: "hash" });
        const chunks = [];
        for ( const b of parts ) {
          const cs = await keep(b.dst);
          chunks.push({ bytes: b.bytes, sha256: cs });
          b.sha256 = cs; delete b.derived;
        }
        await E.store.putIndex(f.sha256, { bytes: f.bytes, chunks });
        for ( const b of parts ) pending.delete(b);
        stats[origin] += f.bytes;
        return;
      }
      await streamParts(body, parts.map((b) => ({ bytes: b.bytes, dst: pending.has(b) ? b.dst : undefined })), {
        signal,
        skip: (i) => !pending.has(parts[i]),
        onBytes: (n, i) => { stats.streamed += n; if ( pending.has(parts[i]) ) { done.set(parts[i], (done.get(parts[i]) ?? 0) + n); report(); } },
        onPart: async (i, view) => {
          const b = parts[i];
          const sha = await keep(view, b.sha256);   // cached only when it matches
          if ( sha !== b.sha256 ) throw err(`${tag(f.name, b)}: sha256 differs from the manifest (got ${sha.slice(0, 12)}, want ${b.sha256.slice(0, 12)})`, { code: "hash" });
          stats[origin] += b.bytes;
          pending.delete(b);
        }
      });
    }

    // (3) an older copy the caller still keeps (no network, no question); ignored when it differs from the manifest
    if ( adopt ) {
      for ( const f of left() ) {
        if ( signal?.aborted ) throw abortError();
        let src = null;
        try { src = await adopt(f.name, a); } catch (e) { E.log(`${tag(f.name)}: adopt: ${e?.message ?? e}`); }
        if ( !src ) continue;
        try {
          const body = src instanceof Uint8Array ? new Response(src).body : (src.ok === false ? null : src.body);
          if ( !body ) throw err("no body", { code: "size" });
          await consume(f, body, "adopted");
          E.log(`${tag(f.name)}: taken over from an older cache (${f.bytes} bytes, sha256 checked)`);
          await onAdopted?.(f.name, true);
        } catch (e) {
          if ( isAbort(e) ) throw e;
          restart(f);
          E.log(`${tag(f.name)}: older copy not used (${e?.message ?? e})`);
          await onAdopted?.(f.name, false, e);
        }
      }
      if ( !pending.size ) return;
    }

    // (4) the source
    const first = sourceUrl(a, a.files[0].name, E.route);
    if ( !first ) throw err(`${keyOf(a)}: no usable source in the manifest`, { code: "noModel" });
    const origin = first.remote ? "remote" : "server";
    if ( first.remote ) {
      const bytes = [...pending].reduce((n, b) => n + b.bytes, 0);
      if ( !allowSource ) throw err(`${keyOf(a)}: ${bytes} bytes would come from the internet; not allowed here`, { code: "needsDownload", bytes });
      if ( !(await confirmSource?.({ bytes, asset: a })) ) throw err(`${keyOf(a)}: download not confirmed`, { code: "needsDownload", bytes, declined: true });
    }
    onStage?.("download");
    askPersist();
    for ( const f of left() ) {
      const { url } = sourceUrl(a, f.name, E.route);
      await retrying(`${tag(f.name)} (${origin})`, async () => {
        stats.requests++;
        const r = await E.fetch(url, { cache: "no-store", signal });
        if ( r.status === 404 ) throw err(`${url}: not found`, { code: "noModel", final: true });
        if ( !r.ok ) throw err(`${url}: HTTP ${r.status}`, { code: "http", status: r.status, final: r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429 });
        await consume(f, r.body, origin);
      }, signal);
    }
  }

  /** Drop an asset (or every asset) from page memory. */
  function forget(a = null) {
    for ( const [k, m] of memory ) if ( !a || k === keyOf(a) ) { if ( m.timer ) E.clearTimer(m.timer); memory.delete(k); }
    if ( a ) states.delete(keyOf(a)); else states.clear();
  }

  /** Delete cached blobs (and derived-file indexes) that no listed asset uses ("remove old versions") -> blobs deleted. */
  async function prune(assets) {
    const keep = new Set(assets.flatMap((a) => blobsOf(a).map((b) => b.sha256)).filter(Boolean));
    const keepIdx = new Set(assets.flatMap((a) => a.files.filter(isDerived).map((f) => f.sha256)));
    for ( const s of await E.store.indexKeys() ) {
      if ( !keepIdx.has(s) ) { await E.store.deleteIndex(s); continue; }
      for ( const c of (await E.store.getIndex(s))?.chunks ?? [] ) keep.add(c.sha256);
    }
    let n = 0;
    for ( const sha of await E.store.keys() ) if ( !keep.has(sha) && await E.store.delete(sha) ) n++;
    return n;
  }

  return { load, sourceState, browserState, available, forget, prune, stats, inMemory: (a) => memory.has(keyOf(a)), askPersist };
}
