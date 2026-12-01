// Downloads audit steps 3 + 4 (owner D2 / D6) and D8, pure Node, no network:
//   - assets.json pins every browser depth / mask model at every precision the settings offer to ONE Hugging Face commit,
//     with bytes + sha256 per file, files the engine and transformers.js read, nothing at "main";
//   - the runtime is a "runtime" asset on this server;
//   - D8: BiRefNet lite is offered and planned only on an adapter with enough storage buffers (16 = RTX 3070 Ti: hidden,
//     skipped without error; 17+: offered and planned), the Depth tab hides its mask cards when nothing runnable is left.
// Run from the module folder: node dev/test-depth-assets.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEPTH_MODELS, MASK_MODELS, normalizeDepth, depthDefaults } from "../scripts/depth-settings.mjs";
import { assetIdOf, assetIdOfRepo, repoFile, RUNTIME_ASSET, MASK_REPOS, MASK_MIN_SB, maskRunnable, maskChoices, planBrowserRun, fileUrl } from "../scripts/depth/plan.mjs";
import { manifestProblems, sourceUrl, isDerived, CHUNK_MAX } from "../scripts/shared/assets/manifest.mjs";

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const man = JSON.parse(fs.readFileSync(path.join(MOD, "assets.json"), "utf8"));
const byId = new Map(man.assets.map((a) => [a.id, a]));
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const browserModels = DEPTH_MODELS.filter((m) => m.engine === "browser").map((m) => ({ key: m.key, repo: m.id, dtypes: Object.keys(m.sizes), file: m.files ?? null, tjs: !m.files, sizes: m.sizes }));
const maskModels = MASK_MODELS.filter((m) => MASK_REPOS[m.key]).map((m) => ({ key: m.key, repo: MASK_REPOS[m.key], dtypes: Object.keys(m.sizes), file: null, tjs: true, sizes: m.sizes }));

await test("assets.json is valid; every model x precision the settings offer has a pinned asset (D6)", () => {
  assert.deepEqual(manifestProblems(man), []);
  const commits = new Map();
  for (const m of [...browserModels, ...maskModels]) {
    for (const d of m.dtypes) {
      const a = byId.get(assetIdOf(m.key, d));
      assert.ok(a, `${m.key} ${d}`);
      assert.equal(assetIdOfRepo(m.repo, d), a.id);
      assert.equal(a.kind, "browser-model");
      assert.equal(a.source.type, "url");
      assert.equal(a.source.url, `https://huggingface.co/${m.repo}/resolve/{revision}/{name}`);
      assert.match(a.source.revision, /^[0-9a-f]{40}$/, "a commit, never main");
      assert.ok(a.version.endsWith(a.source.revision.slice(0, 8)), "the version names the commit");
      // one commit per repo across its precisions
      if (commits.has(m.repo)) assert.equal(commits.get(m.repo), a.source.revision); else commits.set(m.repo, a.source.revision);
      const names = a.files.map((f) => f.name);
      const onnx = repoFile(d, m.file?.[d] ?? null);
      assert.deepEqual(names, m.tjs ? ["config.json", "preprocessor_config.json", onnx] : [onnx], "the files transformers.js / the DA3 runner read");
      for (const f of a.files) { assert.match(f.sha256, /^[0-9a-f]{64}$/); assert.ok(f.bytes > 0); assert.equal(f.chunks, undefined, "HF files: derived chunks (whole sha256 only)"); }
      const big = a.files.find((f) => f.name === onnx);
      assert.ok(Math.abs(big.bytes / 1e6 - m.sizes[d]) / m.sizes[d] < 0.03, `${a.id}: ${big.bytes} bytes vs the settings' ${m.sizes[d]} MB`);
      assert.equal(isDerived(big), big.bytes > CHUNK_MAX);
      assert.equal(sourceUrl(a, onnx).url, `https://huggingface.co/${m.repo}/resolve/${a.source.revision}/${onnx}`);
    }
  }
});

await test("known pins (2026-12-01 main) and the bytes of the live-test downloads", () => {
  const pin = (id) => byId.get(id).source.revision;
  assert.equal(pin("da2-large-fp16"), "1fa1591c7b080e98da9655827c3a33a3972a4a83");
  assert.equal(pin("da2-small-fp16"), "4472b7362082ad9968fee890ca0f1e5aca36b93d");
  assert.equal(pin("da3-mono-large-onnx-fp16"), "17ee0593a09b26b69e0922f1e794fa32b025349e");
  assert.equal(pin("birefnet-lite-fp16"), "de15b22ba131738a16dff04aab8bdf8dc32e3ac1");
  assert.equal(byId.get("da2-large-fp16").files.at(-1).sha256, "8eefc7afb877b10d413c8e1024b012073c6e4f62735d39555b1083fee3aabf0a");
  assert.equal(byId.get("da3-mono-large-onnx-fp16").files[0].bytes, 687732291);
});

await test("the runtime is a 'runtime' asset served by this module (step 4); ToonOut pinned to its HF commit", () => {
  const rt = byId.get(RUNTIME_ASSET);
  assert.equal(rt.kind, "runtime");
  assert.deepEqual(rt.source, { type: "server", path: "modules/moinens-ai-gen/vendor/transformers" });
  assert.deepEqual(rt.files.map((f) => f.name), ["transformers.min.js", "ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm"]);
  assert.match(sourceUrl(rt, "transformers.min.js", (p) => `/${p}`).url, /^\/modules\/moinens-ai-gen\/vendor\/transformers\/transformers\.min\.js\?v=8b5a3171f8876bab$/);
  const t = byId.get("toonout");
  assert.equal(t.source.revision, "1de63fb1c345937e373d7f40d4f6812032356bc5");
});

await test("the old unpinned URL is only the legacy transformers-cache key", () => {
  assert.equal(fileUrl("onnx-community/depth-anything-v2-large", "fp16"), "https://huggingface.co/onnx-community/depth-anything-v2-large/resolve/main/onnx/model_fp16.onnx");
  const eng = fs.readFileSync(path.join(MOD, "scripts/depth/engine.mjs"), "utf8");
  assert.doesNotMatch(eng, /fileUrl/, "the engine never builds a resolve/main URL to fetch");
  assert.match(eng, /resolve\/main\//, "... only to find old cache entries");
});

// ---- D8 ----
const RTX3070TI = { ok: true, f16: true, maxStorageBuffers: 16 };
const BIG_ADAPTER = { ok: true, f16: true, maxStorageBuffers: MASK_MIN_SB };

await test("D8: a 16-storage-buffer adapter (RTX 3070 Ti) does not get BiRefNet lite; the mask cards are hidden", () => {
  assert.equal(MASK_MIN_SB, 17);
  assert.equal(maskRunnable("birefnet-lite", RTX3070TI), false);
  const c = maskChoices(RTX3070TI);
  assert.ok(!c.masks.some((m) => m.key === "birefnet-lite"));
  assert.deepEqual(c.hidden, ["birefnet-lite"]);
  assert.equal(c.ui, false, "no runnable built mask left: no mask cards");
  assert.equal(maskChoices(null).ui, false, "not probed yet = hidden (safe side)");
  assert.equal(maskChoices({ ok: false }).ui, false);
});

await test("D8: an adapter with >= 17 storage buffers gets BiRefNet lite offered and planned", () => {
  assert.equal(maskRunnable("birefnet-lite", BIG_ADAPTER), true);
  const c = maskChoices(BIG_ADAPTER);
  assert.ok(c.masks.some((m) => m.key === "birefnet-lite"));
  assert.equal(c.ui, true);
  assert.deepEqual(c.hidden, []);
  const p = planBrowserRun(normalizeDepth({ mask: { enabled: true, model: "birefnet-lite" } }), BIG_ADAPTER);
  assert.equal(p.mask?.key, "birefnet-lite");
  assert.equal(p.mask.dtype, "fp16");
  assert.ok(!p.notes.includes("maskUnsupported"));
});

await test("D8: a saved BiRefNet choice on a card that cannot run it falls back to no mask, no error, no download", () => {
  const saved = normalizeDepth({ mask: { enabled: true, model: "birefnet-lite" } });
  assert.deepEqual(saved.mask, { enabled: true, model: "birefnet-lite" }, "the stored choice is kept (another browser may run it)");
  assert.deepEqual(depthDefaults().mask, { enabled: true, model: "birefnet-lite" });
  const p = planBrowserRun(saved, RTX3070TI);
  assert.equal(p.error, undefined);
  assert.equal(p.mask, null);
  assert.ok(p.notes.includes("maskUnsupported"));
  assert.equal(p.primary.key, "da2-large", "the depth itself runs as chosen");
  // the GM is told once per browser (run.mjs), the editor offers no mask fields (config-depth.mjs + config.hbs)
  const run = fs.readFileSync(path.join(MOD, "scripts/depth/run.mjs"), "utf8");
  assert.match(run, /n !== "maskUnsupported" \|\| tellOnce\("maskUnsupported"\)/);
  const tpl = fs.readFileSync(path.join(MOD, "templates/config.hbs"), "utf8");
  assert.equal((tpl.match(/\{\{#if depth\.maskUi\}\}/g) ?? []).length, 2, "both mask cards are conditional");
  const cd = fs.readFileSync(path.join(MOD, "scripts/config-depth.mjs"), "utf8");
  assert.match(cd, /maskChoices\(gpuCaps\(\)\)/);
  assert.match(cd, /masks: choice\.masks\.map/);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
