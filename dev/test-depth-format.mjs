// D230-D234 (owner, 2026-12-01): stored depth maps = 12 bits replicated inside the unchanged 16-bit PNG container, PNG
// filter "Up"; encodePng's filter is a parameter that defaults to Paeth, so every other caller (cutouts, Talking Heads
// RGBA / RGB, 8-bit masks) writes the very same bytes as before. Old 16-bit maps load unchanged.
// Golden hashes = the pre-D230 encoder (git a33d43d), same inputs. Pure Node, no Foundry.
// Run from the module folder: node dev/test-depth-format.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { inflateSync } from "node:zlib";
import * as PNG from "../scripts/img/png.mjs";
import * as POST from "../scripts/depth/post.mjs";
import * as PC from "../scripts/parallax/parallax-core.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const sha = (b) => createHash("sha256").update(b).digest("hex");
const w = 23, h = 7;
const D = Float32Array.from({ length: w * h }, (_, i) => ((i * 7919) % 1000) / 999);
const rgba = Uint8Array.from({ length: w * h * 4 }, (_, i) => (i * 37 + (i >> 3)) & 255);
const GOLD = {
  rgba8: "00684856793dcc2cec3b9b07987eb74f6a4d7d358c29a6d5d9a6c6bce5dbdec8",
  rgb8: "a162a9702192d24e9f1794260837cd895e9932bef39e854e4862c8fac09d3aa5",
  depth16: "c4f752c5476c91465a638addd2084b323649efd2c9bfa56db3c45eb77ae7770f",
  rg16: "5fb37608972f8d52c2452dd0f9bfb1a9ac8711063d9fc49779f94aaea08fa89f",
  gray8: "cecce74cdd9fa98660a14a00dccac0832d1a543e608893e001f32b5e383c7e31"
};
/** Row filter bytes of a (non-interlaced) PNG. */
function filtersOf(bytes) {
  const info = PNG.pngInfo(bytes);
  const b = Buffer.from(bytes), idat = [];
  for (let o = 8; o < b.length;) { const len = b.readUInt32BE(o), t = b.toString("latin1", o + 4, o + 8); if (t === "IDAT") idat.push(b.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat)), stride = PNG.pngRawSize(info) / info.h;
  return new Set(Array.from({ length: info.h }, (_, y) => raw[y * stride]));
}
const replicate12 = (v) => Math.round(Math.round((v * 4095) / 65535) * 65535 / 4095);

await test("encodePng without a filter = the pre-D230 bytes (Paeth) for RGBA / RGB / 8-bit grey (Talking Heads, cutouts, masks)", async () => {
  assert.equal(sha(await PNG.encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw: rgba })), GOLD.rgba8);
  assert.equal(sha(await POST.encodePng({ width: w, height: h, colorType: 2, bitDepth: 8, raw: rgba.subarray(0, w * h * 3) })), GOLD.rgb8);
  assert.equal(sha(await POST.encodeGray8(D, w, h)), GOLD.gray8);
  assert.deepEqual([...filtersOf(await PNG.encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw: rgba }))], [4]);
});

await test("encodePng filter parameter: every row gets it, the pixels decode identically (filters 0-4), bad filter refused", async () => {
  assert.equal(PNG.PNG_FILTER?.up, 2, "PNG_FILTER exported");
  for (const f of [0, 1, 2, 3, 4]) {
    const bytes = await PNG.encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw: rgba }, undefined, { filter: f });
    assert.deepEqual([...filtersOf(bytes)], [f], `filter ${f}`);
    assert.deepEqual([...(await PNG.decodePng(bytes)).data], [...rgba], `pixels with filter ${f}`);
  }
  await assert.rejects(PNG.encodePng({ width: 1, height: 1, colorType: 0, bitDepth: 8, raw: new Uint8Array(1) }, undefined, { filter: 5 }), /filter/);
});

await test("encodeDepthPng16: 12-bit replicated values in a 16-bit grey PNG, filter Up, 0 and 65535 kept, error <= 8/65535", async () => {
  assert.equal(POST.DEPTH_BITS, 12);
  const E = Float32Array.from([0, 1, ...D]);
  const bytes = await POST.encodeDepthPng16(E, E.length, 1);
  const p = await PNG.decodePng(bytes);
  assert.deepEqual([p.bitDepth, p.colorType], [16, 0], "same container: 16-bit grey");
  assert.deepEqual([...filtersOf(bytes)], [2], "filter Up");
  const q = POST.toUint16(E);
  assert.equal(p.data[0], 0); assert.equal(p.data[1], 65535);
  for (let i = 0; i < q.length; i++) {
    assert.equal(p.data[i], replicate12(q[i]), `sample ${i}`);
    assert.ok(Math.abs(p.data[i] - q[i]) <= 8, `error ${i}`);
  }
  assert.ok(new Set(p.data).size <= 4096);
});

await test("quantizeDepth16: replicate rounding, idempotent (re-saving a 12-bit map changes nothing), bits 16 = untouched", () => {
  assert.equal(typeof POST.quantizeDepth16, "function");
  const all = Uint16Array.from({ length: 65536 }, (_, i) => i);
  const q = POST.quantizeDepth16(all.slice());
  for (let i = 0; i < 65536; i += 97) assert.equal(q[i], replicate12(i));
  assert.deepEqual([...POST.quantizeDepth16(q.slice())], [...q], "idempotent");
  assert.equal(q[65535], 65535); assert.equal(q[0], 0); assert.equal(new Set(q).size, 4096);
  assert.deepEqual([...POST.quantizeDepth16(all.slice(0, 50), 16)], [...all.slice(0, 50)]);
});

await test("encodeDepthRG16: 12-bit replicated depth in R/G, filter Up, mask in B unchanged", async () => {
  const A = Float32Array.from(D, (v) => 1 - v);
  const bytes = await POST.encodeDepthRG16(D, A, w, h);
  assert.deepEqual([...filtersOf(bytes)], [2]);
  const p = await PNG.decodePng(bytes);
  const q = POST.toUint16(D);
  for (let i = 0; i < w * h; i++) {
    assert.equal(p.data[3 * i] * 256 + p.data[3 * i + 1], replicate12(q[i]));
    assert.equal(p.data[3 * i + 2], Math.round(A[i] * 255));
  }
});

await test("bits 16 + Paeth = the pre-D230 files byte for byte; such an old map loads exactly as before", async () => {
  const old16 = await POST.encodeDepthPng16(D, w, h, undefined, { bits: 16, filter: 4 });
  assert.equal(sha(old16), GOLD.depth16);
  assert.equal(sha(await POST.encodeDepthRG16(D, D, w, h, undefined, { bits: 16, filter: 4 })), GOLD.rg16);
  const s = PC.depthFromPng(await PC.decodePng(old16), { hint: "png16" });
  assert.equal(s.bits, 16);
  const q = POST.toUint16(D);
  for (let i = 0; i < q.length; i++) assert.equal(s.D[i], Math.fround(q[i] / 65535));
});

await test("the loader treats a 12-bit map like any 16-bit file (bits 16: no 8-bit de-quantize), values = v/65535", async () => {
  const s = PC.depthFromPng(await PC.decodePng(await POST.encodeDepthPng16(D, w, h)), { hint: "png16" });
  assert.equal(s.bits, 16);
  const q = POST.toUint16(D);
  for (let i = 0; i < q.length; i++) assert.equal(s.D[i], Math.fround(replicate12(q[i]) / 65535));
});

console.log(`test-depth-format: ${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
