// Pins this module's browser models and runtime in assets.json (downloads audit steps 3 and 4; owner D6, 2026-12-01).
//
//   node tools/pin-assets.mjs            show what would change (nothing is written)
//   node tools/pin-assets.mjs --write    write assets.json (temp file + rename)
//   node tools/pin-assets.mjs --check    only compare the pins with the repos' current "main" (exit 1 when a pin is behind)
//
// Hugging Face models: the commit currently on "main" (/api/models/<repo>/revision/main), every file's bytes and sha256 from
// the tree at THAT commit (/api/models/<repo>/tree/<sha>[/onnx]: an LFS file's sha256 is its LFS oid). No model file is
// downloaded. Small non-LFS files (config.json, preprocessor_config.json: < 64 KB) carry only a git sha1 in the tree, so they
// are fetched at the commit, hashed, and checked against that git sha1 first. Big files get no chunk list: the browser hashes
// them whole while they stream in and cuts them itself (moinen-assets 0.2.0 "derived chunks").
// ToonOut (our own export, already hashed by moinen-assets' CLI): its source becomes the HF repo at the pinned commit after
// every file's bytes and sha256 in the tree equal the manifest (the hashes are never taken from HF).
// The runtime (vendor/transformers: transformers.js + ONNX Runtime Web): bytes + sha256 of the vendored files on disk.
// Every model / precision is pinned, also the ones this card cannot run (BiRefNet lite: metadata only, nothing loads it).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DEPTH_MODELS, MASK_MODELS } from "../scripts/depth-settings.mjs";
import { MASK_REPOS, assetIdOf, repoFile, RUNTIME_ASSET } from "../scripts/depth/plan.mjs";
import { manifestProblems } from "../scripts/shared/assets/manifest.mjs";

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MAN = path.join(MOD, "assets.json");
const HF = "https://huggingface.co";
const SMALL = 64 * 1024;
const TOONOUT_REPO = "moinen/toonout-onnx";
const TOONOUT_COMMIT = "1de63fb1c345937e373d7f40d4f6812032356bc5";
const RUNTIME = {
  dir: "vendor/transformers", version: "4.3.2-ort1.31.0-dev.20260914",
  files: ["transformers.min.js", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"],
  title: "transformers.js 4.3.2 + ONNX Runtime Web 1.31.0-dev (JS + WASM)", licence: "Apache-2.0 (transformers.js) / MIT (ONNX Runtime)"
};
/** extra files a transformers.js pipeline reads next to the ONNX file (onnx-community layout) */
const TJS_EXTRA = ["config.json", "preprocessor_config.json"];

const sha256 = (b) => crypto.createHash("sha256").update(b).digest("hex");
const gitSha1 = (b) => crypto.createHash("sha1").update(Buffer.concat([Buffer.from(`blob ${b.length}\0`), b])).digest("hex");
async function json(url) {
  const r = await fetch(url, { headers: { "user-agent": "asset-pin-tool" } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}
const head = async (repo) => json(`${HF}/api/models/${repo}/revision/main`);
const treeCache = new Map();
async function tree(repo, sha, dir = "") {
  const k = `${repo}@${sha}/${dir}`;
  if (!treeCache.has(k)) treeCache.set(k, json(`${HF}/api/models/${repo}/tree/${sha}${dir ? `/${dir}` : ""}`));
  return treeCache.get(k);
}
/** {name, bytes, sha256} of one repo file at a commit (LFS oid, or a small file fetched + git-sha1-checked). */
async function fileAt(repo, sha, name) {
  const dir = name.includes("/") ? name.slice(0, name.lastIndexOf("/")) : "";
  const e = (await tree(repo, sha, dir)).find((x) => x.type === "file" && x.path === name);
  if (!e) throw new Error(`${repo}@${sha}: no ${name}`);
  if (e.lfs) return { name, bytes: e.lfs.size, sha256: e.lfs.oid };
  if (e.size > SMALL) throw new Error(`${repo}/${name}: ${e.size} bytes without LFS; not fetched`);
  const r = await fetch(`${HF}/${repo}/resolve/${sha}/${name}`);
  if (!r.ok) throw new Error(`${repo}/${name}: HTTP ${r.status}`);
  const b = Buffer.from(await r.arrayBuffer());
  fetched += b.length;
  if (b.length !== e.size || gitSha1(b) !== e.oid) throw new Error(`${repo}/${name}: fetched bytes differ from the tree's git sha1`);
  return { name, bytes: b.length, sha256: sha256(b) };
}
let fetched = 0;

/** The browser models: [{key, repo, title, licence, layout: "tjs" | "bare", files: {dtype: repo file}}]. */
function models() {
  const out = [];
  for (const m of DEPTH_MODELS.filter((x) => x.engine === "browser")) {
    const dtypes = Object.keys(m.sizes);
    out.push({ key: m.key, repo: m.id, title: m.label, licence: m.licence, layout: m.files ? "bare" : "tjs", files: Object.fromEntries(dtypes.map((d) => [d, repoFile(d, m.files?.[d] ?? null)])) });
  }
  for (const mm of MASK_MODELS) {
    const repo = MASK_REPOS[mm.key];
    if (!repo) continue;
    out.push({ key: mm.key, repo, title: mm.label, licence: mm.licence, layout: "tjs", files: Object.fromEntries(Object.keys(mm.sizes).map((d) => [d, repoFile(d)])) });
  }
  return out;
}

async function build(man) {
  const assets = [];
  const changes = [];
  const old = new Map(man.assets.map((a) => [a.id, a]));
  // ToonOut first (unchanged hashes; the source moves to its HF repo once the tree agrees)
  const toon = old.get("toonout");
  if (toon) {
    const files = [];
    const local = path.resolve(MOD, "../../ai-image-gen/_models/toonout");
    for (const f of toon.files) {
      const e = (await tree(TOONOUT_REPO, TOONOUT_COMMIT)).find((x) => x.type === "file" && x.path === f.name);
      if (!e) throw new Error(`toonout/${f.name}: not in ${TOONOUT_REPO}@${TOONOUT_COMMIT}`);
      if (e.lfs) { if (e.lfs.size !== f.bytes || e.lfs.oid !== f.sha256) throw new Error(`toonout/${f.name}: the HF repo differs from assets.json`); }
      else {
        // a non-LFS file has only a git sha1 in the tree: compare it with the local export (nothing fetched)
        const p = path.join(local, f.name);
        const b = fs.existsSync(p) ? fs.readFileSync(p) : null;
        if (!b || sha256(b) !== f.sha256 || b.length !== e.size || gitSha1(b) !== e.oid) throw new Error(`toonout/${f.name}: cannot confirm the HF copy against the local export`);
      }
      files.push(f);
    }
    const source = { type: "url", url: `${HF}/${TOONOUT_REPO}/resolve/{revision}/{name}`, revision: TOONOUT_COMMIT,
      note: "our own export (tools/export-toonout-onnx.py + tools/split-onnx.py), public HF repo; hashes from the local export, checked against the HF tree by tools/pin-assets.mjs" };
    assets.push({ ...toon, source, files });
    if (JSON.stringify(toon.source) !== JSON.stringify(source)) changes.push(`toonout: source -> ${TOONOUT_REPO}@${TOONOUT_COMMIT.slice(0, 8)}`);
  }
  for (const m of models()) {
    const h = await head(m.repo);
    const version = `${String(h.lastModified).slice(0, 10).replaceAll("-", ".")}-${h.sha.slice(0, 8)}`;
    for (const [dtype, file] of Object.entries(m.files)) {
      const id = assetIdOf(m.key, dtype);
      const names = m.layout === "tjs" ? [...TJS_EXTRA, file] : [file];
      const files = [];
      for (const n of names) files.push(await fileAt(m.repo, h.sha, n));
      const a = {
        id, version, kind: "browser-model", title: `${m.title} (${dtype})`, licence: m.licence,
        source: { type: "url", url: `${HF}/${m.repo}/resolve/{revision}/{name}`, revision: h.sha },
        files
      };
      const was = old.get(id);
      if (!was) changes.push(`${id}: new, ${m.repo}@${h.sha.slice(0, 8)}`);
      else if (was.source?.revision !== h.sha || JSON.stringify(was.files) !== JSON.stringify(files)) changes.push(`${id}: ${was.source?.revision?.slice(0, 8)} -> ${h.sha.slice(0, 8)}`);
      assets.push(a);
    }
  }
  const rt = {
    id: RUNTIME_ASSET, version: RUNTIME.version, kind: "runtime", title: RUNTIME.title, licence: RUNTIME.licence,
    source: { type: "server", path: `modules/moinens-ai-gen/${RUNTIME.dir}` },
    files: RUNTIME.files.map((n) => { const b = fs.readFileSync(path.join(MOD, RUNTIME.dir, n)); return { name: n, bytes: b.length, sha256: sha256(b) }; })
  };
  if (JSON.stringify(old.get(RUNTIME_ASSET)) !== JSON.stringify(rt)) changes.push(`${RUNTIME_ASSET}: ${rt.version}`);
  assets.push(rt);
  for (const a of man.assets) if (!assets.some((x) => x.id === a.id)) { assets.push(a); changes.push(`${a.id}: kept as it is (not managed here)`); }
  return { next: { ...man, assets }, changes };
}

async function check(man) {
  let behind = 0;
  for (const m of models()) {
    const h = await head(m.repo);
    for (const d of Object.keys(m.files)) {
      const a = man.assets.find((x) => x.id === assetIdOf(m.key, d));
      const pin = a?.source?.revision ?? "(none)";
      const ok = pin === h.sha;
      if (!ok) behind++;
      console.log(`${ok ? "ok    " : "BEHIND"} ${assetIdOf(m.key, d)}: pinned ${pin.slice(0, 8)}, main ${h.sha.slice(0, 8)}`);
    }
  }
  return behind ? 1 : 0;
}

const args = new Set(process.argv.slice(2));
const man = JSON.parse(fs.readFileSync(MAN, "utf8"));
if (args.has("--check")) process.exitCode = await check(man);
else {
  const { next, changes } = await build(man);
  const bad = manifestProblems(next);
  if (bad.length) { console.error(`the result would be invalid:\n  ${bad.join("\n  ")}`); process.exit(2); }
  console.log(changes.length ? changes.map((c) => `  ${c}`).join("\n") : "  no change");
  console.log(`small files fetched to hash them: ${fetched} bytes`);
  if (args.has("--write")) {
    fs.writeFileSync(`${MAN}.part`, `${JSON.stringify(next, null, 1)}\n`);
    fs.renameSync(`${MAN}.part`, MAN);
    console.log(`written: ${MAN}`);
  } else console.log("(dry run: --write to save)");
}
