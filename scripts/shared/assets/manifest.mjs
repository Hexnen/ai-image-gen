// moinen-assets: the asset manifest (pure, node-tested). A consumer module ships `assets.json` at its root:
//
//   { "schema": 1, "module": "<module id>", "assets": [ {
//       "id": "toonout", "version": "2026.11.30", "kind": "browser-model", "title": "...", "licence": "...",
//       "source": { "type": "server", "path": "<Data-relative folder on the Foundry server>" }
//              | { "type": "url", "url": "https://huggingface.co/<repo>/resolve/{revision}/{name}", "revision": "<commit sha>" },
//       "files": [ { "name": "x.bin", "bytes": 1234, "sha256": "<64 hex>", "chunks"?: [ { "bytes": n, "sha256": "..." }, ... ] } ]
//   } ] }
//
// Owner decision D2 (2026-12-01): the Foundry server is NOT a storage tier for browser models. A model comes from its
// source (Hugging Face, pinned revision; or, while there is no HF copy, an export already lying on the Foundry server) once
// per browser into the persistent, hash-checked Cache Storage. Switching an asset from "server" to "url" is a manifest
// change only (same files, same hashes). Room for a later server tier: a new source type / layer in loader.mjs.
//
// Files above CHUNK_MAX carry chunks: each chunk is one cache entry (< 100 MB, so it also fits where one 669 MB entry was
// refused, the app's browser pane, depth/engine.mjs) with its own sha256, checked while the whole file streams in.

export const SCHEMA = 1;
/** Hard ceiling of one cache entry (one blob). */
export const CHUNK_MAX = 95_000_000;
/** Chunk size used when a file is cut (node CLI `manifest`). */
export const CHUNK_SIZE = 90 * 2 ** 20;
export const KINDS = Object.freeze(["browser-model", "runtime", "comfyui", "node-setup"]);
/** kinds whose files a browser loads (the others are only listed and checked, never fetched by the loader) */
export const LOADABLE = Object.freeze(["browser-model", "runtime"]);
export const SOURCE_TYPES = Object.freeze(["server", "url"]);

const HEX = /^[0-9a-f]{64}$/;
const SAFE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const isCount = (n) => Number.isSafeInteger(n) && n > 0;
const SEG = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,119}$/;
const safePath = (p) => typeof p === "string" && p.split("/").every((x) => SEG.test(x) && !/^\.+$/.test(x));

/** Problems of an asset's source -> [string]. */
export function sourceProblems(s, tag = "asset") {
  if ( !s || typeof s !== "object" ) return [`${tag}: no source`];
  if ( !SOURCE_TYPES.includes(s.type) ) return [`${tag}: source type must be one of ${SOURCE_TYPES.join(", ")}`];
  if ( s.type === "server" && !safePath(s.path) ) return [`${tag}: source.path must be a Data-relative folder`];
  if ( s.type === "url" ) {
    if ( typeof s.url !== "string" || !/^https:\/\/[^/]+\/.*\{name\}/.test(s.url) ) return [`${tag}: source.url must be https:// with {name}`];
    if ( s.url.includes("{revision}") && !(typeof s.revision === "string" && /^[\w.-]{1,64}$/.test(s.revision)) ) return [`${tag}: source.revision missing`];
  }
  return [];
}

/** Problems of one asset entry -> [string] (empty = fine). */
export function assetProblems(a) {
  const bad = [];
  if ( !a || typeof a !== "object" ) return ["not an object"];
  const tag = `asset ${a.id ?? "?"}`;
  if ( typeof a.id !== "string" || !SAFE.test(a.id) ) bad.push(`${tag}: bad id`);
  if ( typeof a.version !== "string" || !SAFE.test(a.version) ) bad.push(`${tag}: bad version`);
  if ( !KINDS.includes(a.kind) ) bad.push(`${tag}: kind must be one of ${KINDS.join(", ")}`);
  if ( LOADABLE.includes(a.kind) ) bad.push(...sourceProblems(a.source, tag));
  if ( !Array.isArray(a.files) || (LOADABLE.includes(a.kind) && !a.files.length) ) { bad.push(`${tag}: no files`); return bad; }
  const names = new Set();
  for ( const f of a.files ) {
    const ft = `${tag} file ${f?.name ?? "?"}`;
    if ( typeof f?.name !== "string" || !SAFE.test(f.name) ) { bad.push(`${ft}: bad name`); continue; }
    if ( names.has(f.name) ) bad.push(`${ft}: listed twice`);
    names.add(f.name);
    if ( !isCount(f.bytes) ) bad.push(`${ft}: bad byte count`);
    if ( !HEX.test(f.sha256 ?? "") ) bad.push(`${ft}: bad sha256`);
    if ( f.chunks == null ) {
      if ( f.bytes > CHUNK_MAX ) bad.push(`${ft}: ${f.bytes} bytes needs chunks (max ${CHUNK_MAX} per cache entry)`);
      continue;
    }
    if ( !Array.isArray(f.chunks) || f.chunks.length < 2 ) { bad.push(`${ft}: chunks must list at least two parts`); continue; }
    let sum = 0;
    for ( const [i, c] of f.chunks.entries() ) {
      if ( !isCount(c?.bytes) || c.bytes > CHUNK_MAX ) bad.push(`${ft} chunk ${i}: bad byte count`);
      if ( !HEX.test(c?.sha256 ?? "") ) bad.push(`${ft} chunk ${i}: bad sha256`);
      sum += c?.bytes ?? 0;
    }
    if ( sum !== f.bytes ) bad.push(`${ft}: chunks add up to ${sum}, not ${f.bytes}`);
  }
  return bad;
}

/** Problems of a whole assets.json -> [string]. */
export function manifestProblems(man) {
  if ( !man || typeof man !== "object" ) return ["no manifest"];
  if ( man.schema !== SCHEMA ) return [`schema must be ${SCHEMA}`];
  if ( !Array.isArray(man.assets) ) return ["no assets list"];
  const bad = [], ids = new Set();
  for ( const a of man.assets ) {
    bad.push(...assetProblems(a));
    if ( ids.has(a?.id) ) bad.push(`asset ${a.id}: listed twice`);
    ids.add(a?.id);
  }
  return bad;
}

/**
 * The blobs (cache entries) of an asset in file order: [{file, index, offset, bytes, sha256}]; `index` = chunk number
 * (-1 for a whole file), `offset` = where it starts in its file.
 */
export function blobsOf(asset, fileNames = null) {
  const out = [];
  for ( const f of asset.files ) {
    if ( fileNames && !fileNames.includes(f.name) ) continue;
    if ( !f.chunks ) { out.push({ file: f.name, index: -1, offset: 0, bytes: f.bytes, sha256: f.sha256 }); continue; }
    let off = 0;
    for ( const [i, c] of f.chunks.entries() ) { out.push({ file: f.name, index: i, offset: off, bytes: c.bytes, sha256: c.sha256 }); off += c.bytes; }
  }
  return out;
}

/** Total bytes of an asset (or of some of its files). */
export const assetBytes = (asset, fileNames = null) => asset.files.filter((f) => !fileNames || fileNames.includes(f.name)).reduce((n, f) => n + f.bytes, 0);
/** Cache Storage key of a blob: by content only (any source, version or module finds the same bytes). */
export const cacheKey = (sha) => `https://moinen-assets.local/sha256/${sha}`;
/** sha256 back from a cache key (null for keys that are not ours). */
export const shaOfKey = (url) => String(url).match(/\/sha256\/([0-9a-f]{64})$/)?.[1] ?? null;
/** Is the source on the internet (GM only, after a confirmation)? */
export const isRemote = (asset) => asset?.source?.type === "url";

/**
 * Where a file of the asset comes from: {url, remote} or null. route(path) makes a server path absolute (getRoute).
 */
export function sourceUrl(asset, fileName, route = (p) => `/${p}`) {
  const s = asset?.source;
  if ( !s || sourceProblems(s).length ) return null;
  if ( s.type === "server" ) return { url: route(`${s.path}/${fileName}`), remote: false };
  return { url: s.url.replaceAll("{name}", encodeURIComponent(fileName)).replaceAll("{revision}", encodeURIComponent(s.revision ?? "")), remote: true };
}

/** Cut `bytes` into chunks of CHUNK_SIZE (the last one shorter) -> [{offset, bytes}]; one entry when it fits in one blob. */
export function chunkPlan(bytes, size = CHUNK_SIZE, max = CHUNK_MAX) {
  if ( bytes <= max ) return [{ offset: 0, bytes }];
  const out = [];
  for ( let off = 0; off < bytes; off += size ) out.push({ offset: off, bytes: Math.min(size, bytes - off) });
  return out;
}

/** a < b -> negative (numeric dotted parts) */
export function cmpVer(a, b) {
  const pa = String(a).split(".").map(Number), pb = String(b).split(".").map(Number);
  for ( let i = 0; i < Math.max(pa.length, pb.length, 3); i++ ) if ( (pa[i] || 0) !== (pb[i] || 0) ) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

/** Human size: "455 MB" (MiB, rounded). */
export const mb = (n) => `${Math.round((Number(n) || 0) / 2 ** 20)} MB`;
