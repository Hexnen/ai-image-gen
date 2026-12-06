// 2026-12-02 (Map Parallax dedup): api.imgLib (scripts/img/img-lib.mjs), the versioned public library over ai-gen's pure
// image code for other modules (Map Parallax, which vendored png.mjs / worker-client.mjs and copied quantizeDepth16 until
// then). Checks: the documented names, the members ARE ai-gen's own functions, the new 16-bit-samples writer gives the very
// bytes of encodeDepthPng16, the import graph stays worker-safe (pure files only), and the api wiring. Pure Node.
// Run from the module folder: node dev/test-img-lib.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as LIB from "../scripts/img/img-lib.mjs";
import * as PNG from "../scripts/img/png.mjs";
import * as WC from "../scripts/img/worker-client.mjs";
import * as POST from "../scripts/depth/post.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

await test("the documented names, version 1, members = ai-gen's own (no copies)", () => {
  assert.equal(LIB.version, LIB.IMG_LIB_VERSION);
  assert.equal(LIB.IMG_LIB_VERSION, 1);
  for (const k of LIB.IMG_LIB_NAMES) assert.notEqual(LIB[k], undefined, k);
  for (const k of ["crc32", "deflateZlib", "inflateZlib", "encodePng", "decodePng", "pngInfo", "PNG_FILTER"]) assert.equal(LIB[k], PNG[k], k);
  assert.equal(LIB.workerClient, WC.workerClient);
  for (const k of ["quantizeDepth16", "DEPTH_BITS", "DEPTH_PNG_FILTER", "encodeDepthPng16Samples"]) assert.equal(LIB[k], POST[k], k);
  assert.match(LIB.IMG_LIB_URL, /\/scripts\/img\/img-lib\.mjs$/);
});

await test("encodeDepthPng16Samples: the bytes of encodeDepthPng16 for the same heights; the input untouched; decodes back (D230)", async () => {
  const w = 33, h = 9, v = Uint16Array.from({ length: w * h }, (_, i) => (i * 7919 + 5) & 0xffff), keep = v.slice();
  const D = Float32Array.from(v, (x) => x / 65535);
  const a = await LIB.encodeDepthPng16Samples(v, w, h), b = await POST.encodeDepthPng16(D, w, h, PNG.deflateZlib);
  assert.deepEqual([...a], [...b]);
  assert.deepEqual([...v], [...keep]);
  const d = await LIB.decodePng(a);
  assert.deepEqual([d.w, d.h, d.bitDepth, d.colorType], [w, h, 16, 0]);
  assert.deepEqual([...d.data], [...LIB.quantizeDepth16(v.slice())]);
  const raw16 = await LIB.encodeDepthPng16Samples(v, w, h, undefined, { bits: 16, filter: LIB.PNG_FILTER.sub });
  assert.deepEqual([...(await LIB.decodePng(raw16)).data], [...v], "bits 16: lossless");
  assert.equal(LIB.pngInfo(raw16).bitDepth, 16);
});

await test("worker-safe: img-lib's import graph is pure (no Foundry / DOM / PIXI files)", () => {
  const seen = new Set(), stack = ["scripts/img/img-lib.mjs"];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = read(f);
    for (const m of src.matchAll(/^(?:import|export) [^;]*? from "(.+)";/gm)) stack.push(new URL(m[1], `file:///x/${f}`).pathname.slice(3));
  }
  assert.deepEqual([...seen].sort(), ["scripts/constants.mjs", "scripts/depth/post.mjs", "scripts/depth/relief.mjs", "scripts/img/img-lib.mjs", "scripts/img/png.mjs", "scripts/img/worker-client.mjs"]);
  for (const f of seen) assert.doesNotMatch(read(f).replace(/globalThis\.ui[^\n]*/g, ""), /^\s*(?:const|let)?[^\n/]*\b(game|canvas|PIXI|document)\./m, f);
});

await test("wiring: api.imgLib on every client (module.mjs, before the GM-only part), apiVersion 5", () => {
  const m = read("scripts/module.mjs");
  assert.match(m, /import \{ IMG_LIB_VERSION \} from "\.\/img\/img-lib\.mjs";/);
  assert.match(m, /imgLib: \{ version: IMG_LIB_VERSION, url: new URL\("\.\/img\/img-lib\.mjs", import\.meta\.url\)\.href, load: \(\) => import\("\.\/img\/img-lib\.mjs"\) \},/);
  assert.ok(m.indexOf("imgLib:") < m.indexOf("if (game.user.isGM) {\n    Object.assign(api,"), "every client");
  assert.match(m, /apiVersion: 5,/);
});

console.log(`\n${passed} passed`);
