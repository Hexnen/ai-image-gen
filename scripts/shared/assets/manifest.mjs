// moinen-assets: the asset manifest (pure, node-tested). A consumer module ships `assets.json` at its root:
//
//   { "schema": 1, "module": "<module id>", "assets": [ {
//       "id": "toonout", "version": "2026.11.30", "kind": "browser-model", "title": "...", "licence": "...",
//       "source": { "type": "server", "path": "<Data-relative folder on the Foundry server>" }
//              | { "type": "url", "url": "https://huggingface.co/<repo>/resolve/{revision}/{name}", "revision": "<commit sha>" },
//       "files": [ { "name": "x.bin", "bytes": 1234, "sha256": "<64 hex>", "chunks"?: [ { "bytes": n, "sha256": "..." }, ... ] } ]
//   } ] }
//
// A file name may be a relative path ("onnx/model_fp16.onnx", the layout of a Hugging Face repo): safe segments only.
// Owner D6 (2026-12-01): a huggingface.co source is pinned to a commit (url with {revision}, revision = 40 hex); "main"
// or a url without {revision} is refused. A "server" file is asked for with ?v=<its sha256 prefix>, so no proxy or CDN
// (Cloudflare keeps .js/.wasm for hours) can hand out an older copy under the same URL (audit B2).
//
// Owner decision D2 (2026-12-01): the Foundry server is NOT a storage tier for browser models. A model comes from its
// source (Hugging Face, pinned revision; or, while there is no HF copy, an export already lying on the Foundry server) once
// per browser into the persistent, hash-checked Cache Storage. Switching an asset from "server" to "url" is a manifest
// change only (same files, same hashes). Room for a later server tier: a new source type / layer in loader.mjs.
//
// Files above CHUNK_MAX are cut into chunks: each chunk is one cache entry (< 100 MB, so it also fits where one 669 MB entry
// was refused, the app's browser pane) with its own sha256. Two ways:
//   listed chunks   "chunks": [{bytes, sha256}] in the manifest (a local export: the CLI hashes them), each checked as it
//                   streams in;
//   derived chunks  no "chunks" (a remote file whose host publishes only the whole-file sha256, e.g. an HF LFS oid): the
//                   whole file is hashed while it streams in (bytes.mjs createSha256), and only when it matches is it cut
//                   by chunkPlan, each chunk cached under its own sha256 plus a small index entry (indexKey(file sha256)
//                   -> the chunk list). Later reads go by the index and check every chunk again.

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
/** a file name: a safe relative path of at most 200 characters ("model.onnx", "onnx/model_fp16.onnx") */
const safeName = (n) => typeof n === "string" && n.length <= 200 && SAFE.test(n.split("/")[0]) && safePath(n);
/** hosts whose sources must name a pinned commit (owner D6) */
const PINNED_HOSTS = /^https:\/\/(huggingface\.co|hf\.co)\//;
const COMMIT = /^[0-9a-f]{40}$/;

/** Problems of an asset's source -> [string]. */
export function sourceProblems(s, tag = "asset") {
  if ( !s || typeof s !== "object" ) return [`${tag}: no source`];
  if ( !SOURCE_TYPES.includes(s.type) ) return [`${tag}: source type must be one of ${SOURCE_TYPES.join(", ")}`];
  if ( s.type === "server" && !safePath(s.path) ) return [`${tag}: source.path must be a Data-relative folder`];
  if ( s.type === "url" ) {
    if ( typeof s.url !== "string" || !/^https:\/\/[^/]+\/.*\{name\}/.test(s.url) ) return [`${tag}: source.url must be https:// with {name}`];
    if ( s.url.includes("{revision}") && !(typeof s.revision === "string" && /^[\w.-]{1,64}$/.test(s.revision)) ) return [`${tag}: source.revision missing`];
    if ( PINNED_HOSTS.test(s.url) && !(s.url.includes("{revision}") && COMMIT.test(s.revision ?? "")) ) return [`${tag}: a Hugging Face source must be pinned to a commit ({revision} in the url, revision = 40 hex; D6)`];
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
    if ( !safeName(f?.name) ) { bad.push(`${ft}: bad name`); continue; }
    if ( names.has(f.name) ) bad.push(`${ft}: listed twice`);
    names.add(f.name);
    if ( !isCount(f.bytes) ) bad.push(`${ft}: bad byte count`);
    if ( !HEX.test(f.sha256 ?? "") ) bad.push(`${ft}: bad sha256`);
    if ( f.chunks == null ) continue;   // above CHUNK_MAX: derived chunks (cut at the first download, see the header)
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

/** Is this file cut into derived chunks (above CHUNK_MAX, no chunks listed)? */
export const isDerived = (f) => !f.chunks && f.bytes > CHUNK_MAX;

/** Is a derived file's index entry {bytes, chunks: [{bytes, sha256}]} sound for file f? */
export function indexFits(f, idx) {
  if ( !idx || idx.bytes !== f.bytes || !Array.isArray(idx.chunks) || idx.chunks.length < 2 ) return false;
  let sum = 0;
  for ( const c of idx.chunks ) { if ( !isCount(c?.bytes) || c.bytes > CHUNK_MAX || !HEX.test(c?.sha256 ?? "") ) return false; sum += c.bytes; }
  return sum === f.bytes;
}

/**
 * The blobs (cache entries) of an asset in file order: [{file, index, offset, bytes, sha256}]; `index` = chunk number
 * (-1 for a whole file), `offset` = where it starts in its file. A derived file uses its index entry from `indexes`
 * (Map file sha256 -> {chunks}); without one its blobs follow chunkPlan with sha256 null and `derived: true` (not known
 * until the file has been downloaded and checked once).
 */
export function blobsOf(asset, fileNames = null, indexes = null) {
  const out = [];
  for ( const f of asset.files ) {
    if ( fileNames && !fileNames.includes(f.name) ) continue;
    const chunks = f.chunks ?? (isDerived(f) ? (indexes?.get(f.sha256)?.chunks ?? chunkPlan(f.bytes).map((c) => ({ bytes: c.bytes, sha256: null }))) : null);
    if ( !chunks ) { out.push({ file: f.name, index: -1, offset: 0, bytes: f.bytes, sha256: f.sha256 }); continue; }
    let off = 0;
    for ( const [i, c] of chunks.entries() ) {
      const b = { file: f.name, index: i, offset: off, bytes: c.bytes, sha256: c.sha256 };
      if ( !c.sha256 ) b.derived = true;
      out.push(b); off += c.bytes;
    }
  }
  return out;
}

/** Total bytes of an asset (or of some of its files). */
export const assetBytes = (asset, fileNames = null) => asset.files.filter((f) => !fileNames || fileNames.includes(f.name)).reduce((n, f) => n + f.bytes, 0);
/** Cache Storage key of a blob: by content only (any source, version or module finds the same bytes). */
export const cacheKey = (sha) => `https://moinen-assets.local/sha256/${sha}`;
/** Cache Storage key of a derived file's chunk index (by the whole file's sha256). */
export const indexKey = (sha) => `https://moinen-assets.local/index/${sha}`;
/** file sha256 back from an index key (null for other keys). */
export const shaOfIndexKey = (url) => String(url).match(/\/index\/([0-9a-f]{64})$/)?.[1] ?? null;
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
  const enc = String(fileName).split("/").map(encodeURIComponent).join("/");
  if ( s.type === "server" ) {
    const sha = asset.files?.find((f) => f.name === fileName)?.sha256;
    return { url: `${route(`${s.path}/${enc}`)}${sha ? `?v=${sha.slice(0, 16)}` : ""}`, remote: false };
  }
  return { url: s.url.replaceAll("{name}", enc).replaceAll("{revision}", encodeURIComponent(s.revision ?? "")), remote: true };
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
