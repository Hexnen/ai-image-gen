// 2026-12-09: NB3 normals that arrive through the Batch API AFTER their depth map was saved (run.mjs attachNormals) get exactly
// the geometry the Now path gives them: the map's align warp is kept on disk (align.mjs warpRecord, sidecar align.warpFile) and
// replayed; an "Align to picture" version gets its source version's normals through its own warp (carryNormals), oldest first.
// Compared byte for byte with the other order (the normals line first: runDepth recover finds them by name = the Now code path,
// then realignDepth carries them). Pure Node, stubbed Foundry I/O: NO paid call, NO key, NO network, NO download.
// Run from the module folder: node dev/test-depth-normals-late.mjs
import assert from "node:assert/strict";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import pathMod from "node:path";
import { readPng } from "./png-node.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const F = class {};
globalThis.foundry ??= {};
foundry.data ??= { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F } };
foundry.utils ??= { escapeHTML: (s) => s, getRoute: (p) => `/${p}` };
globalThis.game ??= { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
globalThis.ui = { notifications: { warn: () => {}, info: () => {} } };
const quiet = console.warn;
console.warn = () => {};

const AL = await import("../scripts/depth/align.mjs");
const N3 = await import("../scripts/depth/nb3.mjs");
const { depthPathsFor } = await import("../scripts/depth/post.mjs");
const RUN = await import("../scripts/depth/run.mjs");
const { DEPTH_CANDIDATE_DIR, NORMALS_CANDIDATE_DIR } = await import("../scripts/depth/candidates.mjs");
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");

/** Same synthetic figure as test-depth-realign.mjs. */
function figure(w, h, { dx = 0, dy = 0, s = 1 } = {}) {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let u = (x + 0.5) / w, v = (y + 0.5) / h;
    u = (u - 0.5 - dx) / s + 0.5; v = (v - 0.5 - dy) / s + 0.5;
    let d = 0.08 + 0.1 * v;
    const torso = ((u - 0.5) / 0.17) ** 2 + ((v - 0.52) / 0.22) ** 2 < 1;
    const head = ((u - 0.5) / 0.08) ** 2 + ((v - 0.2) / 0.07) ** 2 < 1;
    const armL = Math.abs(u - 0.27) < 0.05 && v > 0.33 && v < 0.75;
    const armR = Math.abs(u - 0.73) < 0.05 && v > 0.33 && v < 0.75;
    const legs = (Math.abs(u - 0.43) < 0.06 || Math.abs(u - 0.57) < 0.06) && v > 0.65 && v < 0.97;
    if (torso || legs) d = 0.6 + 0.15 * (1 - Math.abs(u - 0.5) * 4);
    if (armL || armR) d = 0.75;
    if (head) d = 0.8;
    D[y * w + x] = d;
  }
  return D;
}
const toRGBA = (D) => { const o = new Uint8ClampedArray(D.length * 4); for (let i = 0; i < D.length; i++) { const v = Math.round(D[i] * 255); o.set([v, v, v, 255], i * 4); } return o; };
/** Normals tied to a figure: tilted right-facing where it is near (> 0.5), facing the camera elsewhere (NB3 encoding). */
const normalsOn = (D) => { const o = new Uint8ClampedArray(D.length * 4); for (let i = 0; i < D.length; i++) o.set(D[i] > 0.5 ? [51, 128, 230, 255] : [128, 128, 255, 255], i * 4); return o; };

const W = 120, H = 180;
const KEY = "worlds/x/hero.webp";
const DIR = depthPathsFor(KEY).dir;
const STEM = depthPathsFor(KEY).stem;
const RUNID = "r9";
const CAND = `${DEPTH_CANDIDATE_DIR}/${STEM}.${RUNID}.png`, NCAND = `${NORMALS_CANDIDATE_DIR}/${STEM}.${RUNID}.png`;
const OFF = figure(W, H, { dx: 0.05, dy: -0.02, s: 1.06 });        // the paid picture: off the picture's figure
const browserMap = (t) => depthPathsFor(KEY, { engine: "browser", run: t.toString(36) });
const tmp = mkdtempSync(pathMod.join(os.tmpdir(), "aigen-normals-late-"));
const depth = normalizeDepth({ engine: "generative" });

/**
 * A stubbed world. `refs`: browser maps on disk at the start ({t, D}); `normalsFirst`: the normals picture is kept before the
 * depth line is applied. Files written by the runs are read back (PNG bytes decoded for real, sidecars / warps as JSON).
 */
function world({ refs = [], normalsFirst = false } = {}) {
  const pics = new Map();          // path -> {rgba, w, h} (pictures on disk at the start)
  const uploads = new Map();       // path -> bytes
  const blobs = new Map();         // Blob -> {rgba, w, h}
  const tombs = [], remembered = [], loads = [];
  let active = null;
  let clock = 1_800_000_000_000;
  const json = new Map();          // path -> object (sidecars + preset)
  pics.set(KEY, { rgba: toRGBA(figure(W, H)), w: W, h: H });
  pics.set(CAND, { rgba: toRGBA(OFF), w: W, h: H });
  const addRef = (t, D) => {
    const p = browserMap(t);
    pics.set(p.depth, { rgba: toRGBA(D), w: W, h: H });
    json.set(p.meta, { v: 2, source: KEY, depth: p.depth, engine: "browser", encoding: { format: "png16" } });
  };
  for (const r of refs) addRef(r.t, r.D);
  const addNormals = () => pics.set(NCAND, { rgba: normalsOn(OFF), w: W, h: H });
  if (normalsFirst) addNormals();
  const inDir = (dir) => new Set([...pics.keys(), ...uploads.keys(), ...json.keys()].filter((p) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes("/")));
  const decodePngBytes = (bytes) => { const f = pathMod.join(tmp, `p${Math.random().toString(36).slice(2)}.png`); writeFileSync(f, bytes); const r = readPng(f); return { rgba: r.px, w: r.w, h: r.h }; };
  const deps = {
    io: {
      ensureDir: async () => {}, sleep: async () => {},
      list: async (dir) => inDir(dir),
      size: async () => 900_000,
      tombstone: async (p) => { tombs.push(p); return { path: p }; },
      upload: async (dir, file) => {
        const p = `${dir}/${file.name}`;
        const b = new Uint8Array(await file.arrayBuffer());
        if (/_(depth|normals|mask)\.png$|_warp\.json$/.test(p) && uploads.has(p)) throw new Error(`overwrote ${p}`);
        uploads.set(p, b);
        if (p.endsWith(".json")) json.set(p, JSON.parse(new TextDecoder().decode(b)));
        return { path: p };
      }
    },
    index: {
      keyOf: (p) => p,
      lookup: async (k) => (k === KEY && active ? { ...active } : null),
      remember: async (k, info) => { remembered.push({ k, info }); active = { ...info }; return true; },
      entries: () => (active ? [{ image: KEY }] : [])
    },
    loadImage: async (p) => {
      loads.push(p);
      if (pics.has(p)) { const b = new Blob([new Uint8Array([blobs.size])]); blobs.set(b, pics.get(p)); return { ...pics.get(p), blob: b }; }
      if (uploads.has(p)) { const b = new Blob([uploads.get(p)]); blobs.set(b, decodePngBytes(uploads.get(p))); return { blob: b }; }
      throw new Error(`unexpected load ${p}`);
    },
    loadBytes: async (p) => { if (uploads.has(p)) return uploads.get(p); throw new Error(`unexpected bytes ${p}`); },
    readJson: async (p) => { if (json.has(p)) return structuredClone(json.get(p)); throw new Error(`404 ${p}`); },
    decode: async (b) => blobs.get(b),
    engine: { probeWebGPU: async () => ({ ok: false }), isCached: async () => false, isLoaded: () => false, estimateDepth: async () => { throw new Error("no model run"); }, figureMask: async () => { throw new Error("no mask run"); } },
    now: () => (clock += 60_000)
  };
  const sidecarOf = (depthPath) => json.get(RUN.sidecarPathOf(depthPath));
  return { deps, uploads, json, tombs, remembered, loads, addRef, addNormals, sidecarOf, decodePngBytes, get active() { return active; } };
}
/** The depth line applied (batch handler -> runDepth recover from the kept picture). */
const applyDepth = (w) => RUN.runDepth({ path: KEY, depth, recover: { candidatePath: CAND }, noDownload: true, deps: w.deps });
const attach = (w) => RUN.attachNormals({ path: KEY, normalsPath: NCAND, deps: w.deps });
const normalsBytes = (w, depthPath) => w.uploads.get(depthPath.replace(/_depth\.png$/, "_normals.png"));
const same = (a, b, msg) => { assert.ok(a && b, `${msg}: missing bytes`); assert.ok(Buffer.from(a).equals(Buffer.from(b)), msg); };

await test("warpRecord / warpArgsOf: affine + field round-trip bit for bit; another size or junk throws", () => {
  const r = AL.alignDepth(OFF, W, H, { ref: { depth: figure(W, H) } });
  assert.ok(r.warped && r.warp, r.status);
  const rec = JSON.parse(JSON.stringify(AL.warpRecord(r.warp.args, W, H)));
  const args = AL.warpArgsOf(rec, W, H);
  assert.equal(args.length, r.warp.args.length);
  assert.deepEqual(args[0], r.warp.args[0]);
  if (args.length > 1) { assert.deepEqual(Array.from(args[1]), Array.from(r.warp.args[1])); assert.deepEqual(Array.from(args[2]), Array.from(r.warp.args[2])); assert.deepEqual(args.slice(3), r.warp.args.slice(3)); }
  assert.deepEqual(Array.from(AL.warpFull(OFF, W, H, ...args)), Array.from(r.D), "the stored warp gives the saved depth exactly");
  assert.throws(() => AL.warpArgsOf(rec, W + 1, H), /not 121 x 180/);
  assert.throws(() => AL.warpArgsOf({ ...rec, kind: "x" }, W, H));
  assert.throws(() => AL.warpArgsOf({ ...rec, field: rec.field ? { ...rec.field, ux: "AAAA" } : { w: 2, h: 2, ux: "AAAA", uy: "AAAA" } }, W, H), /bytes/);
  const affine = AL.warpArgsOf(JSON.parse(JSON.stringify(AL.warpRecord([r.warp.args[0]], W, H))), W, H);
  assert.equal(affine.length, 1);
});

await test("normals line first (noMap), then the depth line: found by name, warped like the map; no warp file is kept", async () => {
  const w = world({ refs: [{ t: 1000, D: figure(W, H) }] });
  assert.equal((await attach(w)).why, "noMap", "nothing saved before the map");
  assert.equal(w.uploads.size, 0);
  w.addNormals();
  const r = await applyDepth(w);
  assert.equal(r.align.warped, true, r.align.summary);
  assert.ok(normalsBytes(w, r.depthPath));
  const m = w.sidecarOf(r.depthPath);
  assert.equal(m.normals.warped, true);
  assert.equal(m.align.warpFile, undefined, "normals saved with the map: no warp file needed");
  assert.ok(![...w.uploads.keys()].some((p) => p.endsWith("_warp.json")));
});

await test("depth line first (warped at generation), normals later: the SAME bytes as the other order; warp kept; index bumped; picture emptied", async () => {
  const ref = [{ t: 1000, D: figure(W, H) }];
  const late = world({ refs: ref });
  const r = await applyDepth(late);
  assert.equal(r.align.warped, true, r.align.summary);
  const m0 = late.sidecarOf(r.depthPath);
  assert.equal(m0.normals, undefined);
  assert.equal(m0.align.warpFile, RUN.warpPathOf(r.depthPath));
  assert.ok(late.json.get(m0.align.warpFile)?.kind === "align-warp");
  late.addNormals();
  const remembered0 = late.remembered.length;
  const a = await attach(late);
  assert.equal(a.attached, true, JSON.stringify(a));
  assert.equal(a.versions.length, 1);
  const first = world({ refs: ref, normalsFirst: true });
  const r2 = await applyDepth(first);
  same(normalsBytes(late, r.depthPath), normalsBytes(first, r2.depthPath), "late normals = normals saved with the map (Now code path)");
  // the bug: without the warp they would differ
  const unwarped = await N3.normalsPng(normalsOn(OFF), W, H, W, H);
  assert.ok(!Buffer.from(unwarped.bytes).equals(Buffer.from(normalsBytes(late, r.depthPath))), "the warp was applied");
  const m = late.sidecarOf(r.depthPath);
  const want = first.sidecarOf(r2.depthPath).normals;
  assert.deepEqual({ ...m.normals, path: "" }, { ...want, path: "" }, "the same sidecar record");
  assert.equal(late.remembered.length, remembered0 + 1, "active map: new index revision");
  assert.deepEqual(late.tombs.filter((p) => p === NCAND), [NCAND]);
  assert.equal((await attach(late)).why, "has", "a second apply changes nothing");
});

for (const kind of ["warped at generation, then Align to picture (from the map)", "unwarped at generation, then Align to picture (from the picture)"]) {
  await test(`several versions (${kind}): every version gets the Now path's normals, byte for byte, oldest first`, async () => {
    const genWarp = kind.startsWith("warped");
    // generation: a reference that lines up with the picture (warp) or none (no warp); later a newer reference moved a little
    const refs = genWarp ? [{ t: 1000, D: figure(W, H) }] : [];
    const later = figure(W, H, { dx: 0.03, dy: 0.015 });
    const run = async (w) => {
      const r0 = await applyDepth(w);
      assert.equal(!!r0.align.warped, genWarp, r0.align.summary);
      w.addRef(5000, later);
      const r1 = await RUN.realignDepth({ path: KEY, depth, deps: w.deps });
      assert.equal(r1.realign.saved, true, r1.align.summary);
      assert.equal(r1.realign.from, genWarp ? "map" : "candidate");
      return [r0, r1];
    };
    const late = world({ refs });
    const [l0, l1] = await run(late);
    assert.equal(late.sidecarOf(l1.depthPath).align.warpFile, RUN.warpPathOf(l1.depthPath));
    assert.equal(late.sidecarOf(l0.depthPath).align?.warpFile, genWarp ? RUN.warpPathOf(l0.depthPath) : undefined, "a warp file only for a warped map");
    late.addNormals();
    const a = await attach(late);
    assert.equal(a.attached, true, JSON.stringify(a));
    assert.deepEqual(a.versions.map((v) => v.depth), [l0.depthPath, l1.depthPath]);
    assert.equal(a.normalsPath, l1.depthPath.replace(/_depth\.png$/, "_normals.png"));
    const first = world({ refs, normalsFirst: true });
    const [f0, f1] = await run(first);
    same(normalsBytes(late, l0.depthPath), normalsBytes(first, f0.depthPath), "version 1");
    same(normalsBytes(late, l1.depthPath), normalsBytes(first, f1.depthPath), "version 2 (Align to picture)");
    const n1 = late.sidecarOf(l1.depthPath).normals, w1 = first.sidecarOf(f1.depthPath).normals;
    assert.deepEqual([n1.warped, n1.from, n1.candidate, n1.size], [w1.warped, l0.depthPath.replace(/_depth\.png$/, "_normals.png"), NCAND, [W, H]]);
    assert.equal(late.active.depth, l1.depthPath);
    assert.deepEqual(late.tombs.filter((p) => p === NCAND), [NCAND]);
  });
}

await test("a warped map from before 2026-12-09 (no warp kept): NO normals (never misaligned ones), sidecar untouched, picture kept", async () => {
  const w = world({ refs: [{ t: 1000, D: figure(W, H) }] });
  const r = await applyDepth(w);
  const metaPath = RUN.sidecarPathOf(r.depthPath);
  const old = w.json.get(metaPath);
  delete old.align.warpFile;
  w.json.set(metaPath, old);
  w.addNormals();
  const before = new Set(w.uploads.keys());
  const a = await attach(w);
  assert.deepEqual([a.attached, a.why], [false, "warp"]);
  assert.ok(![...w.uploads.keys()].some((p) => !before.has(p)), "nothing written");
  assert.equal(w.json.get(metaPath).normals, undefined);
  assert.ok(!w.tombs.includes(NCAND), "the normals picture is kept");
});

await test("an unwarped map (already lined up): attached exactly as before (no warp, no warp file)", async () => {
  const w = world({ refs: [{ t: 1000, D: OFF }] });
  const r = await applyDepth(w);
  assert.ok(!r.align.warped, r.align.summary);
  assert.ok(![...w.uploads.keys()].some((p) => p.endsWith("_warp.json")));
  w.addNormals();
  const a = await attach(w);
  assert.equal(a.attached, true);
  const plain = await N3.normalsPng(normalsOn(OFF), W, H, W, H);
  same(normalsBytes(w, r.depthPath), plain.bytes, "no warp: the picture at the map's size");
  assert.equal(w.sidecarOf(r.depthPath).normals.warped, undefined);
});

rmSync(tmp, { recursive: true, force: true });
console.warn = quiet;
console.log(`\n${passed} passed`);
