// node dev/test-cutout.mjs — cutout (scripts/cutout/): the pure parts (settings, sizes, mask clean-up, edge colour, PNG
// round trip with straight alpha, file target, Talking Heads art change), the portrait-menu entry, and source checks
// (the OpenAI path only through executeGeneration, no own fetch to OpenAI; a transparent-capable model only).
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import {
  normalizeCutoutSettings, transparentModels, openaiSize, toonoutInput, resizeMap, dropSpecks, decontaminate, composeCutout,
  alphaOf, clearShare, maskProblem, cutoutTarget, talkingHeadsArt, DEFAULT_CUTOUT_PROMPT, CUTOUT_METHODS,
  segmentProblem, segmentBytes, freeAfter, progressParts, realLoss, finishCutout
} from "../scripts/cutout/cutout-core.mjs";
import { encodePng, boxMean } from "../scripts/depth/post.mjs";
import { menuEntries, BUILTIN } from "../scripts/portrait-menu-core.mjs";
import { MODELS } from "../scripts/providers/models.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const ids = (l) => l.map((e) => e.id);

await test("settings: defaults (ToonOut, low, keep pixels, Talking Heads on, menu on, default prompt)", () => {
  const s = normalizeCutoutSettings(undefined, ["m1", "m2"]);
  assert.deepEqual(s, { enabled: true, method: "toonout", model: "m1", quality: "low", keepPixels: true, talkingHeads: true, prompt: DEFAULT_CUTOUT_PROMPT, runwareModel: "runware:112@5" });
});
await test("settings: bad values fall back to base, then defaults; unknown model -> first transparent one", () => {
  const s = normalizeCutoutSettings({ method: "x", model: "zzz", quality: "max", enabled: false, prompt: "  " }, ["m1", "m2"], { method: "openai", quality: "high" });
  assert.equal(s.method, "openai"); assert.equal(s.model, "m1"); assert.equal(s.quality, "high"); assert.equal(s.enabled, false);
  assert.equal(s.prompt, DEFAULT_CUTOUT_PROMPT);
  assert.deepEqual(CUTOUT_METHODS, ["toonout", "openai", "runware"]);
  // Runware (2026-12-06): a known model id is kept, an unknown one falls back to the default (BiRefNet General)
  assert.equal(normalizeCutoutSettings({ method: "runware", runwareModel: "runware:109@1" }, ["m1"]).runwareModel, "runware:109@1");
  assert.equal(normalizeCutoutSettings({ method: "runware", runwareModel: "evil" }, ["m1"]).runwareModel, "runware:112@5");
  assert.equal(normalizeCutoutSettings({ method: "runware" }, ["m1"]).method, "runware");
  assert.equal(normalizeCutoutSettings({}, ["gpt-image-2.6-flare", "gpt-image-2.5-flare"]).model, "gpt-image-2.5-flare", "verified 2.5 preferred");
});
await test("models: only catalog entries with transparent: true (never gpt-image-2)", () => {
  const t = transparentModels(MODELS.openai);
  assert.ok(t.length > 0);
  for (const id of t) assert.equal(MODELS.openai.find((m) => m.id === id).transparent, true);
  assert.ok(!t.includes("gpt-image-2"));
  assert.deepEqual(transparentModels([{ id: "a", transparent: true }, { id: "b" }, { id: "c", transparent: false }]), ["a"]);
});
await test("openaiSize: aspect -> the closest of the three sizes", () => {
  assert.deepEqual(openaiSize(1024, 1024), { width: 1024, height: 1024 });
  assert.deepEqual(openaiSize(941, 1672), { width: 1024, height: 1536 });
  assert.deepEqual(openaiSize(1920, 1080), { width: 1536, height: 1024 });
});
await test("toonoutInput: ImageNet normalisation, CHW", () => {
  const rgba = new Uint8ClampedArray(4 * 4); rgba.set([255, 0, 128, 255], 0);
  const x = toonoutInput(rgba, 2);
  assert.ok(Math.abs(x[0] - (1 - 0.485) / 0.229) < 1e-5);
  assert.ok(Math.abs(x[4] - (0 - 0.456) / 0.224) < 1e-5);
  assert.ok(Math.abs(x[8] - (128 / 255 - 0.406) / 0.225) < 1e-5);
});
await test("resizeMap: identity, constant stays constant, edges kept", () => {
  const a = Float32Array.from([0, 1, 0, 1]);
  assert.deepEqual([...resizeMap(a, 2, 2, 2, 2)], [0, 1, 0, 1]);
  const c = resizeMap(new Float32Array(16).fill(0.5), 4, 4, 9, 7);
  assert.ok(c.every((v) => Math.abs(v - 0.5) < 1e-6));
  const up = resizeMap(Float32Array.from([0, 1]), 2, 1, 8, 1);
  assert.equal(up[0], 0); assert.equal(up[7], 1);
});
await test("dropSpecks: a 2 px island goes, the figure stays", () => {
  const w = 100, h = 100, A = new Float32Array(w * h);
  for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) A[y * w + x] = 1;
  A[5 * w + 5] = 0.9; A[5 * w + 6] = 0.9;
  const out = dropSpecks(A, w, h, { frac: 0.001 });
  assert.equal(out[5 * w + 5], 0); assert.equal(out[50 * w + 50], 1);
  assert.equal(A[5 * w + 5], Math.fround(0.9), "input untouched");
});
await test("decontaminate: opaque pixels exact, a soft edge loses the background colour", () => {
  // figure red (1,0,0) on the left, background green on the right, a soft column between
  const w = 40, h = 8, N = w * h, rgb = new Float32Array(N * 3), A = new Float32Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = x < 18 ? 1 : x === 18 ? 0.5 : 0;
    A[i] = a;
    rgb[i * 3] = a; rgb[i * 3 + 1] = 1 - a; rgb[i * 3 + 2] = 0;   // the observed mix
  }
  const F = decontaminate(rgb, A, w, h, [6, 2]);
  const i0 = 3 * w + 5, ie = 3 * w + 18;
  assert.deepEqual([F[i0 * 3], F[i0 * 3 + 1]], [1, 0], "opaque exact");
  assert.ok(F[ie * 3 + 1] < 0.25 && F[ie * 3] > 0.75, `edge pixel is mostly red now: ${F[ie * 3].toFixed(2)},${F[ie * 3 + 1].toFixed(2)}`);
});
await test("composeCutout: alpha from the mask, RGB of opaque pixels unchanged", () => {
  const w = 30, h = 30, N = w * h, rgba = new Uint8ClampedArray(N * 4), A = new Float32Array(N);
  for (let i = 0; i < N; i++) { rgba.set([10, 200, 30, 255], i * 4); A[i] = (i % w) < 15 ? 1 : 0; }
  const out = composeCutout(rgba, A, w, h);
  assert.deepEqual([...out.slice(0, 4)], [10, 200, 30, 255]);
  assert.equal(out[(w - 1) * 4 + 3], 0);
  assert.ok(Math.abs(clearShare(alphaOf(out, N)) - 0.5) < 1e-9);
});
await test("maskProblem: no transparency / empty / ok", () => {
  assert.equal(maskProblem(new Float32Array(100).fill(1)), "noTransparency");
  assert.equal(maskProblem(new Float32Array(100)), "empty");
  const a = new Float32Array(100); a.fill(1, 0, 60);
  assert.equal(maskProblem(a), "");
});
await test("PNG: RGBA straight alpha round trip keeps the RGB of a = 0 pixels", async () => {
  const raw = Uint8Array.from([255, 0, 0, 255, 0, 200, 0, 0, 1, 2, 3, 128, 9, 9, 9, 0]);
  const deflate = async (b) => new Uint8Array(zlib.deflateSync(b));
  const png = await encodePng({ width: 2, height: 2, colorType: 6, bitDepth: 8, raw }, deflate);
  // decode: find IDAT, inflate, undo the Paeth filter
  let o = 8, idat = [];
  while (o < png.length) {
    const len = new DataView(png.buffer, png.byteOffset + o).getUint32(0);
    const type = String.fromCharCode(...png.slice(o + 4, o + 8));
    if (type === "IDAT") idat.push(png.slice(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const f = zlib.inflateSync(Buffer.concat(idat.map((x) => Buffer.from(x))));
  const stride = 8, out = new Uint8Array(16);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < 2; y++) for (let x = 0; x < stride; x++) {
    const a = x >= 4 ? out[y * stride + x - 4] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= 4 && y ? out[(y - 1) * stride + x - 4] : 0;
    out[y * stride + x] = (f[y * (stride + 1) + 1 + x] + paeth(a, b, c)) & 0xff;
  }
  assert.deepEqual([...out], [...raw]);
});
await test("cutoutTarget: next to a portrait in ai-image-gen, else ai-image-gen/_cutout; safe stem", () => {
  assert.deepEqual(cutoutTarget("ai-image-gen/invincible/actor-superhero/atom-eve-mx2.webp", "t1"), { dir: "ai-image-gen/invincible/actor-superhero", name: "atom-eve-mx2_cutout-t1" });
  assert.deepEqual(cutoutTarget("modules/invincible-core/assets/actors/atom eve.webp", "t2"), { dir: "ai-image-gen/_cutout", name: "atom-eve_cutout-t2" });
  assert.deepEqual(cutoutTarget("ai-image-gen/_charref/x/y.webp", "t3").dir, "ai-image-gen/_cutout");
  assert.deepEqual(cutoutTarget("worlds/w/portraits/Białowłosa%20x.png?123", "t4").name, "Bialowlosa-x_cutout-t4");
});
await test("Talking Heads art: none -> v1 {base, cutout, depth}; v1 keeps bust fields", () => {
  assert.deepEqual(talkingHeadsArt(undefined, { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set, { base: "p.webp", cutout: "c.png", depth: "d.png" });
  const r = talkingHeadsArt({ base: "p.webp", cutout: "old.png", depth: "d0.png", heightMul: 1.2, flip: true }, { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set;
  assert.deepEqual(r, { base: "p.webp", cutout: "c.png", depth: "d.png", heightMul: 1.2, flip: true });
  // a new portrait without a map: the old portrait's map would not line up
  const r2 = talkingHeadsArt({ base: "old.webp", depth: "d0.png" }, { portrait: "p.webp", cutout: "c.png", depth: "" }).set;
  assert.equal(r2.depth, undefined);
});
await test("Talking Heads art: v2 default replaced only when it shows this portrait / an earlier cutout", () => {
  const v2 = (img, origin) => ({ v: 2, sets: { base: { id: "base", default: "neutral", order: ["neutral", "smile"], items: { neutral: { img, depth: "d0", origin }, smile: { img: "s.png", depth: "sd", origin: "gen" } } } } });
  const ok = talkingHeadsArt(v2("p.webp", "anchor"), { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set;
  assert.equal(ok.sets.base.items.neutral.img, "c.png"); assert.equal(ok.sets.base.items.neutral.depth, "d.png");
  assert.equal(ok.sets.base.items.smile.img, "s.png");
  assert.equal(talkingHeadsArt(v2("old-cut.png", "upload"), { portrait: "p.webp", cutout: "c.png", previous: ["old-cut.png"] }).set.sets.base.items.neutral.img, "c.png");
  assert.equal(talkingHeadsArt(v2("gen-anchor.png", "anchor"), { portrait: "p.webp", cutout: "c.png" }).skip, "expressions");
  assert.equal(talkingHeadsArt(v2("p.webp", "gen"), { portrait: "p.webp", cutout: "c.png" }).skip, "expressions");
  assert.equal(talkingHeadsArt({ v: 2, sets: {} }, { portrait: "p", cutout: "c" }).skip, "noDefault");
});
await test("portrait menu: cutout after Karta postaci, before Upscale; GM only; off without the switch", () => {
  assert.ok(BUILTIN.some((e) => e.id === "cutout" && e.icon.includes("scissors")));
  assert.deepEqual(ids(menuEntries({ isGM: true, canGenerate: true, charRef: true, cutout: true, upscale: true, realImage: true, isActor: true })), ["generate", "charref", "cutout", "upscale", "depth"]);
  assert.deepEqual(ids(menuEntries({ isGM: false, cutout: true })), []);
  assert.deepEqual(ids(menuEntries({ isGM: true, cutout: false, realImage: true })), []);
});
await test("source: the OpenAI method goes through executeGeneration (limits, log, cost), never its own fetch", () => {
  const flow = src("scripts/cutout/cutout-flow.mjs");
  assert.match(flow, /executeGeneration\(\{/);
  assert.doesNotMatch(flow, /api\.openai\.com|fetch\([^)]*openai/);
  assert.match(flow, /transparent: true/);
  for (const f of ["cutout/toonout.mjs", "cutout/toonout-run.mjs", "ml/model-worker.mjs", "ml/model-host.mjs", "ml/gpu-device.mjs"]) {
    assert.doesNotMatch(src(`scripts/${f}`), /huggingface|https?:\/\//, `ToonOut never goes to the internet (${f})`);
  }
  assert.match(src("scripts/cutout/toonout-run.mjs"), /local_files_only: true/);
});
await test("source: tab Wycinanie right after Karta postaci, en + pl strings complete", () => {
  const app = src("scripts/config-app.mjs");
  assert.match(app, /id: "charref"[^\n]*\n[^\n]*\n\s*\{ id: "cutout"/);
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const keys = Object.keys(en).filter((k) => k.startsWith("AIIMG.Cutout.") || k === "AIIMG.Tabs.Cutout" || k === "AIIMG.PortraitMenu.Cutout");
  assert.ok(keys.length > 40);
  for (const k of keys) assert.ok(pl[k], `pl missing ${k}`);
  assert.equal(pl["AIIMG.Tabs.Cutout"], "Wycinanie");
  const used = new Set([...src("templates/cutout.hbs").matchAll(/"(AIIMG\.Cutout\.[\w.]+)"/g)].map((m) => m[1]));
  for (const k of used) assert.ok(en[k] && pl[k], `missing ${k}`);
});

await test("segments: manifest check, bytes, tensors freed after their last use", () => {
  const man = {
    input: "img", output: "mask",
    weights: { file: "t.weights.bin", bytes: 1000, tensors: { w1: ["float16", [2, 2], 0, 8], w2: ["float32", [4], 64, 16] } },
    segments: [
      { file: "t.s00.onnx", bytes: 10, inputs: ["img"], weights: ["w1"], outputs: ["a", "b"] },
      { file: "t.s01.onnx", bytes: 20, inputs: ["a"], weights: [], outputs: ["c"] },
      { file: "t.s02.onnx", bytes: 30, inputs: ["img", "b", "c"], weights: ["w2"], outputs: ["mask"] }
    ],
    lastUse: { img: 2, a: 1, b: 2, c: 2, mask: 3 }
  };
  assert.equal(segmentProblem(man), "");
  assert.equal(segmentBytes(man), 1060);
  assert.deepEqual(freeAfter(man, 1), ["a"]);
  assert.deepEqual(freeAfter(man, 2).sort(), ["b", "c", "img"]);
  assert.deepEqual(freeAfter(man, 3), [], "the output is never freed");
  assert.match(segmentProblem({ ...man, segments: [man.segments[1]] }), /input a/);
  assert.match(segmentProblem({ ...man, segments: [{ ...man.segments[0], weights: ["nope"] }] }), /weight nope/);
  assert.match(segmentProblem({ ...man, segments: [{ ...man.segments[0], file: "../x.onnx" }] }), /bad file/);
  assert.notEqual(segmentProblem(null), "");
});
await test("progress: a percentage only with a known total (owner: 100% from the start)", () => {
  assert.deepEqual(progressParts({ loaded: 166 * 2 ** 20, total: 451 * 2 ** 20, unit: "bytes" }), { pct: 36, mb: 166, totalMb: 451 });
  assert.deepEqual(progressParts({ loaded: 5 * 2 ** 20, total: 0, unit: "bytes" }), { mb: 5 }, "unknown total: MB only, no %");
  assert.deepEqual(progressParts({ loaded: 12, total: 23, unit: "steps" }), { pct: 52, step: 12, steps: 23 });
  assert.equal(progressParts(null), null);
  const t = src("scripts/cutout/toonout.mjs");
  assert.doesNotMatch(t, /progress_callback/, "the library's progress (loaded == total without Content-Length) is not used");
  // 2026-12-01 (moinen-assets): the download total comes from assets.json, through the shared loader's onProgress
  assert.match(t, /A\(\)\.load\(TOONOUT_ASSET, \{\s*onProgress,/, "the download total comes from the manifest");
});
await test("errors: shown as plain text escaped once by the template; a lost GPU device needs a reload", () => {
  const app = src("scripts/cutout/cutout-app.mjs");
  assert.doesNotMatch(app, /safeMessage/, "safeMessage escapes HTML and {{error}} escapes again (&#x27; on screen)");
  assert.match(src("templates/cutout.hbs"), /\{\{error\}\}/);
  const t = src("scripts/cutout/toonout.mjs");
  assert.match(t, /deviceDead = true/);
  assert.match(src("scripts/cutout/toonout-run.mjs"), /model\?\.dispose/, "2026-12-02: the chain lives in toonout-run.mjs");
});
await test("device loss (D26): ORT's own destroy after our release is not a loss; anything else is", () => {
  assert.equal(realLoss("destroyed", true), false, "planned: ORT destroys the device when its last session is released");
  assert.equal(realLoss("destroyed", false), true, "destroyed while our session still runs on it");
  assert.equal(realLoss("unknown", true), true, "OOM / driver reset after release");
  assert.equal(realLoss("unknown", false), true);
  assert.equal(realLoss(undefined, false), true);
  // 2026-12-02: the chain moved to toonout-run.mjs; 2026-12-03: its device watcher is the shared ml/gpu-device.mjs
  const t = src("scripts/cutout/toonout-run.mjs");
  assert.match(t, /gpu\.planned\(s\.device\);\s*await s\.model\?\.dispose/, "the device is marked released before dispose (ORT destroys it inside)");
  assert.match(src("scripts/ml/gpu-device.mjs"), /realLoss\(info\?\.reason, released\.has\(dev\)\)/);
  assert.equal((t.match(/if \(gpu\.dead\(\)\) throw gpuLostError\(\)/g) ?? []).length, 2, "checked at the start and before each segment");
  assert.match(t, /if \(gpu\.dead\(\) \|\| await gpu\.isLost\(session\.device\)\) \{ gpu\.kill\(\); throw gpuLostError\(\); \}[\s\S]*?releaseSession\(done1\)/,
    "after each segment: a device already lost before our release is a real loss");
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  for (const k of ["gpuLost", "runtimeBroken", "reload", "noModel"]) assert.ok(en[`AIIMG.Cutout.Problem.${k}`] && pl[`AIIMG.Cutout.Problem.${k}`], k);
});

// ---- 2026-12-02 (owner: the cutout chokes the PC, Foundry ran out of memory): lighter post, same bytes ----
// The implementations before that day, frozen here as the oracle: the lighter ones must give exactly the same numbers.
const ref = {
  boxMean(src, w, h, r) {
    if (r <= 0) return Float32Array.from(src);
    const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
    for (let y = 0; y < h; y++) { const row = y * w; let s = 0; for (let x = 0; x <= Math.min(r, w - 1); x++) s += src[row + x];
      for (let x = 0; x < w; x++) { const a = x - r, b = x + r; tmp[row + x] = s / (Math.min(w - 1, b) - Math.max(0, a) + 1); if (b + 1 < w) s += src[row + b + 1]; if (a >= 0) s -= src[row + a]; } }
    for (let x = 0; x < w; x++) { let s = 0; for (let y = 0; y <= Math.min(r, h - 1); y++) s += tmp[y * w + x];
      for (let y = 0; y < h; y++) { const a = y - r, b = y + r; out[y * w + x] = s / (Math.min(h - 1, b) - Math.max(0, a) + 1); if (b + 1 < h) s += tmp[(b + 1) * w + x]; if (a >= 0) s -= tmp[a * w + x]; } }
    return out;
  },
  dropSpecks(A, w, h, { thr = 0.05, frac = 0.0002 } = {}) {
    const out = Float32Array.from(A), lab = new Int32Array(w * h), min = frac * w * h, stack = new Int32Array(w * h);
    let id = 0;
    for (let s = 0; s < w * h; s++) {
      if (lab[s] || out[s] <= thr) continue;
      id++; let top = 0, n = 0; stack[top++] = s; lab[s] = id; const members = [];
      while (top) { const p = stack[--top]; members.push(p); n++; const px = p % w, py = (p - px) / w;
        for (let dy = -1; dy <= 1; dy++) { const yy = py + dy; if (yy < 0 || yy >= h) continue;
          for (let dx = -1; dx <= 1; dx++) { const xx = px + dx; if ((!dx && !dy) || xx < 0 || xx >= w) continue; const q = yy * w + xx; if (!lab[q] && out[q] > thr) { lab[q] = id; stack[top++] = q; } } } }
      if (n < min) for (const p of members) out[p] = 0;
    }
    return out;
  },
  decontaminate(rgb, A, w, h, radii = [90, 6]) {
    const N = w * h; let F = Float32Array.from(rgb), B = Float32Array.from(rgb);
    const ch = (arr, c) => { const o = new Float32Array(N); for (let i = 0; i < N; i++) o[i] = arr[i * 3 + c]; return o; };
    for (const r of radii) {
      const ba = ref.boxMean(A, w, h, r), nf = new Float32Array(N * 3), nb = new Float32Array(N * 3);
      for (let c = 0; c < 3; c++) {
        const Fc = ch(F, c), Bc = ch(B, c), Ic = ch(rgb, c), fa = new Float32Array(N), bb = new Float32Array(N);
        for (let i = 0; i < N; i++) { fa[i] = Fc[i] * A[i]; bb[i] = Bc[i] * (1 - A[i]); }
        const bF = ref.boxMean(fa, w, h, r), bB = ref.boxMean(bb, w, h, r);
        for (let i = 0; i < N; i++) { const f = bF[i] / (ba[i] + 1e-5), b = bB[i] / ((1 - ba[i]) + 1e-5), a = A[i];
          nf[i * 3 + c] = Math.min(1, Math.max(0, f + a * (Ic[i] - a * f - (1 - a) * b))); nb[i * 3 + c] = b; }
      }
      F = nf; B = nb;
    }
    const out = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) { const k = Math.min(1, Math.max(0, (A[i] - 0.98) / 0.02)); for (let c = 0; c < 3; c++) out[i * 3 + c] = F[i * 3 + c] * (1 - k) + rgb[i * 3 + c] * k; }
    return out;
  }
};
// a figure (soft-edged ellipse), specks of several sizes, a noisy background; deterministic
function scene(w, h, seed = 7) {
  let x = seed >>> 0; const rnd = () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296);
  const A = new Float32Array(w * h), rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let i = 0; i < w; i++) {
    const d = Math.hypot((i - w * 0.5) / (w * 0.3), (y - h * 0.55) / (h * 0.4));
    let a = Math.min(1, Math.max(0, (1.08 - d) * 6));
    if (rnd() < 0.004) a = rnd();   // single-pixel specks
    A[y * w + i] = a;
    const p = (y * w + i) * 4; rgba[p] = rnd() * 255; rgba[p + 1] = (i * 3) & 255; rgba[p + 2] = (y * 5) & 255; rgba[p + 3] = 255;
  }
  for (let k = 0; k < 6; k++) { const cx = Math.floor(rnd() * (w - 6)), cy = Math.floor(rnd() * (h - 6)), s = 1 + k; for (let y = cy; y < cy + s; y++) for (let i = cx; i < cx + s; i++) A[y * w + i] = 0.9; }
  return { A, rgba };
}
const same = (a, b, what) => { assert.equal(a.length, b.length, `${what}: length`); for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) assert.fail(`${what}: differs at ${i}: ${a[i]} vs ${b[i]}`); };

await test("boxMean (memory): reused buffers and out = src give the same numbers as fresh arrays", () => {
  const w = 53, h = 37, { A } = scene(w, h, 3);
  for (const r of [0, 1, 6, 90]) {
    const want = ref.boxMean(A, w, h, r);
    same(boxMean(A, w, h, r), want, `r ${r} fresh`);
    same(boxMean(A, w, h, r, new Float32Array(w * h), new Float32Array(w * h)), want, `r ${r} buffers`);
    const inPlace = Float32Array.from(A);
    same(boxMean(inPlace, w, h, r, inPlace, new Float32Array(w * h)), want, `r ${r} out = src`);
  }
});
await test("dropSpecks (memory): component sizes instead of member lists, the same mask", () => {
  for (const [w, h, frac] of [[64, 48, 0.0002], [64, 48, 0.003], [31, 77, 0.01], [5, 5, 0.5]]) {
    const { A } = scene(w, h, w + h);
    same(dropSpecks(A, w, h, { frac }), ref.dropSpecks(A, w, h, { frac }), `${w}x${h} frac ${frac}`);
  }
});
await test("decontaminate (memory): in place, reused buffers, the same colours (radii 90/6, 6/2, one, three)", () => {
  const w = 71, h = 53, { A, rgba } = scene(w, h, 11);
  const rgb = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c] / 255;
  const keep = Float32Array.from(rgb), keepA = Float32Array.from(A);
  for (const radii of [[90, 6], [6, 2], [4], [9, 5, 2]]) same(decontaminate(rgb, A, w, h, radii), ref.decontaminate(rgb, A, w, h, radii), `radii ${radii}`);
  same(rgb, keep, "the input colours are not touched"); same(A, keepA, "the mask is not touched");
});
await test("composeCutout + finishCutout: the same bytes as before; the mask is stretched and checked first", () => {
  const w = 90, h = 120, { A, rgba } = scene(w, h, 5);
  const N = w * h, a = ref.dropSpecks(A, w, h), rgb = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c] / 255;
  const F = ref.decontaminate(rgb, a, w, h), want = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) { for (let c = 0; c < 3; c++) want[i * 4 + c] = Math.round(F[i * 3 + c] * 255); want[i * 4 + 3] = Math.round(Math.min(1, Math.max(0, a[i])) * 255); }
  same(composeCutout(rgba, A, w, h), want, "composeCutout");
  // the ToonOut way: a square mask stretched onto the portrait
  const sq = 64, M = resizeMap(A, w, h, sq, sq);
  const fin = finishCutout({ rgba, w, h, A: M, aw: sq, ah: sq });
  same(fin.rgba, composeCutout(rgba, resizeMap(M, sq, sq, w, h), w, h), "finishCutout = resize + compose");
  assert.equal(finishCutout({ rgba, w, h, A: new Float32Array(N).fill(1) }).problem, "noTransparency");
  assert.equal(finishCutout({ rgba, w, h, A: new Float32Array(N) }).problem, "empty");
  same(finishCutout({ rgba, w, h, A, clean: false }).rgba, composeCutout(rgba, A, w, h, { clean: false }), "clean: false");
});
await test("cutout post off the page: a worker with finishCutout, ended when idle; the page only without a worker", () => {
  const f = src("scripts/cutout/cutout-flow.mjs"), wk = src("scripts/cutout/cutout-worker.mjs");
  assert.match(f, /workerClient\(new URL\("\.\/cutout-worker\.mjs", import\.meta\.url\)/);
  assert.match(f, /idleMs: CUTOUT_WORKER_IDLE_MS/);
  assert.match(f, /if \(cutWorker\.worker\(\)\)/, "worker first");
  assert.match(f, /return finishCutout\(/, "the page only as the fallback");
  assert.doesNotMatch(f, /composeCutout\(/, "no compose on the page any more");
  assert.match(wk, /import \{ finishCutout, pixelsOf, toonoutInput, cutoutWebp \} from "\.\/cutout-core\.mjs"/);
  assert.match(wk, /\[r\.rgba\.buffer\]/, "the result is handed back, not copied");
});
await test("ToonOut picture work off the page (2026-12-03 hitches): full-size bitmap decoded off-thread, input maths + WebP in the worker", () => {
  const f = src("scripts/cutout/cutout-flow.mjs"), wk = src("scripts/cutout/cutout-worker.mjs"), t = src("scripts/cutout/toonout.mjs");
  assert.match(f, /export async function bitmapOf\(img\) \{[\s\S]*?return createImageBitmap\(await res\.blob\(\)\);/, "decoded from the file's bytes, off the page");
  assert.match(f, /const bitmap = rgba \? null : await bitmapOf\(img\);/, "no createImageBitmap(<img>) on the page");
  assert.doesNotMatch(f, /await createImageBitmap\(img\)/, "keycut too");
  assert.match(f, /toonoutMask\(img, \{ onStage, onProgress, signal, noDownload, input: \(\) => inputOffPage\(img\) \}\)/);
  assert.match(f, /const px = pixelsOf\(img, TOONOUT_RES, TOONOUT_RES\);\n  return new Float32Array\(await cutWorker\.call\(\{ op: "input", rgba: px\.buffer \}, \[px\.buffer\]\)\);/,
    "a big picture's input pixels stay drawn from the <img> (Chromium draws it from a smaller decode; a bitmap differs)");
  assert.match(f, /export async function cutoutFile\(r\) \{\n  return \(await webpOffPage\(r\)\) \?\? cutoutPng\(r\);/);
  assert.match(f, /async function webpOffPage\(r\) \{[\s\S]*?cutWorker\.call\(\{ op: "webp"[\s\S]*?return cutoutWebp\(r\);/, "page encode without a worker or when it fails");
  assert.match(wk, /const px = bitmap \? pixelsOf\(bitmap, ev\.data\.res, ev\.data\.res, "low"\) : new Uint8ClampedArray\(rgba\);\n      bitmap\?\.close\?\.\(\);\n      const input = toonoutInput\(px\);/, "the same maths as the page");
  assert.match(wk, /cutoutWebp\(\{ rgba, w, h \}\)/);
  assert.match(t, /\(await makeInput\?\.\(\)\) \?\? toonoutInput\(pixelsOf\(img, TOONOUT_RES, TOONOUT_RES\)\)/, "made here when there is no worker");
});

await test("2026-12-03 no hitches: a picture below 2 x TOONOUT_RES is drawn for ToonOut's input in the worker; the depth run's picture is decoded there", async () => {
  const f = src("scripts/cutout/cutout-flow.mjs"), wk = src("scripts/cutout/cutout-worker.mjs"), run = src("scripts/depth/run.mjs"), dec = src("scripts/img/decode.mjs");
  const { TOONOUT_RES } = await import("../scripts/cutout/cutout-core.mjs");
  assert.match(f, /export const BITMAP_INPUT_MAX_SIDE = 2 \* TOONOUT_RES - 2;/);
  assert.equal(2 * TOONOUT_RES - 2, 2046, "measured boundary (harness aig-input-check): short side 2046 the same, 2047 differs");
  assert.match(src("scripts/cutout/cutout-worker.mjs"), /pixelsOf\(bitmap, ev\.data\.res, ev\.data\.res, "low"\)/, "the bitmap is drawn the way Chromium draws the <img>");
  assert.match(f, /if \(Math\.min\(img\.naturalWidth, img\.naturalHeight\) <= BITMAP_INPUT_MAX_SIDE\) \{\n    const bitmap = await bitmapOf\(img\)\.catch\(\(\) => null\);/, "only small enough pictures; a file a bitmap cannot read: the page");
  assert.match(f, /cutWorker\.call\(\{ op: "input", bitmap, res: TOONOUT_RES \}, \[bitmap\]\)/, "the bitmap is handed over");
  // the depth run's picture: blobPixels (one function) in the cutout worker, the page only as the fallback
  assert.match(dec, /export async function blobPixels\(blob, \{ maxSide = 0 \} = \{\}\)/);   // api.depth v3: maxSide (big maps)
  assert.match(run, /import \{ blobPixels \} from "\.\.\/img\/decode\.mjs";/);
  assert.match(run, /return \(await decodeOffPage\(blob, \{ maxSide \}\)\) \?\? blobPixels\(blob, \{ maxSide \}\);/);
  assert.doesNotMatch(run, /getImageData/, "no full-size readback on the page in run.mjs");
  assert.match(wk, /if \(op === "decode"\) \{\n      const \{ rgba: px, w: pw, h: ph, srcW, srcH \} = await blobPixels\(ev\.data\.blob, \{ maxSide: ev\.data\.maxSide \}\);\n      self\.postMessage\(\{ id, ok: true, r: \{ rgba: px\.buffer, w: pw, h: ph, srcW, srcH \} \}, \[px\.buffer\]\);/, "moved back, not copied");
  assert.match(f, /export async function decodeOffPage\(blob, \{ maxSide = 0 \} = \{\}\) \{\n  if \(!cutWorker\.worker\(\)\) return null;/);
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exit(1);
