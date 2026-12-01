// Depth-format measurement (dev only, 2026-12-01). Reads copies in ./in/maps, re-encodes with the module's OWN encoder
// (encodeDepthPng16 / encodePng / deflateZlib = CompressionStream "deflate", as in the browser), loads every variant through
// the module's OWN runtime pipeline (prepareDepth: decodePng -> depthFromPng (box-downscale) -> conditionDepth -> toHalf),
// and compares with today's 16-bit file. Writes out/results.json + out/results.md and float dumps for render.py.
// Run: node dev/depth-format/measure.mjs
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";
import { encodeDepthPng16 as encodeNew, encodeGray8, encodeDepthRG16 as encodeRGNew } from "../../scripts/depth/post.mjs";
// D230 made 12 bits + "Up" the default: this measurement re-encodes with the encoding of the files BEFORE D230 (16 bits,
// Paeth), so it stays reproducible; verify-d230.mjs checks the new default encoder against it.
const encodeDepthPng16 = (D, w, h) => encodeNew(D, w, h, undefined, { bits: 16, filter: 4 });
const encodeDepthRG16 = (D, A, w, h) => encodeRGNew(D, A, w, h, undefined, { bits: 16, filter: 4 });
import { decodePng, deflateZlib, crc32 } from "../../scripts/img/png.mjs";
import { prepareDepth, MAX_SHIFT, depthFromPng, conditionDepth } from "../../scripts/parallax/parallax-core.mjs";
import { halfToFloat } from "../../scripts/img/half.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IN = path.join(HERE, "in", "maps"), OUT = path.join(HERE, "out");
fs.mkdirSync(path.join(OUT, "dump"), { recursive: true });

// the module's real settings
const PORTRAIT = { maxSide: 1024, condition: { dilatePx: 2, normalBlurPx: 0, normals: "guided" }, half: true }; // portrait.mjs DEPTH_SIDE + portraitCondition(viewDefaults) + RGBA16F
const FULL = { maxSide: 0, condition: { dilatePx: 2, normalBlurPx: 0, normals: "guided" }, half: false };       // worst case: full resolution, float32
const STRENGTHS = [0.5, 1]; // default (depth-settings / viewDefaults / token STRENGTH_DEFAULT) and the slider max

// ---------- quantizers (input: Uint16 samples) ----------
const quant = {
  replicate: (v, b) => { const m = (1 << b) - 1; return Math.round(Math.round((v * m) / 65535) * 65535 / m); },
  zerolow: (v, b) => { const s = 16 - b, m = (1 << b) - 1; return Math.min(m, Math.round(v / (1 << s))) << s; }
};
const quantize = (U, b, kind) => { const o = new Uint16Array(U.length); for (let i = 0; i < U.length; i++) o[i] = quant[kind](U[i], b); return o; };
const toD = (U) => Float32Array.from(U, (v) => v / 65535);

// ---------- alternative filters / deflate (same PNG layout as scripts/img/png.mjs, only the filter byte changes) ----------
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
function filterRows(raw, w, h, bpp, mode) {
  const stride = w * bpp, out = new Uint8Array((stride + 1) * h), row = new Uint8Array(stride);
  const pred = (f, r, x) => {
    const a = x >= bpp ? raw[r + x - bpp] : 0, b = r >= stride ? raw[r - stride + x] : 0, c = x >= bpp && r >= stride ? raw[r - stride + x - bpp] : 0;
    return f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
  };
  for (let y = 0; y < h; y++) {
    const r = y * stride, o = y * (stride + 1);
    let best = mode === "adaptive" ? -1 : mode, bestSum = Infinity;
    if (mode === "adaptive") {
      for (let f = 0; f < 5; f++) { // libpng's heuristic: minimum sum of |signed residual bytes|
        let s = 0;
        for (let x = 0; x < stride; x++) { const d = (raw[r + x] - pred(f, r, x)) & 0xff; s += d < 128 ? d : 256 - d; }
        if (s < bestSum) { bestSum = s; best = f; }
      }
    }
    out[o] = best;
    for (let x = 0; x < stride; x++) out[o + 1 + x] = (raw[r + x] - pred(best, r, x)) & 0xff;
  }
  return out;
}
function pngFromIdat(w, h, bitDepth, colorType, idat) {
  const chunks = [];
  const chunk = (type, data) => {
    const b = new Uint8Array(12 + data.length), dv = new DataView(b.buffer);
    dv.setUint32(0, data.length); for (let i = 0; i < 4; i++) b[4 + i] = type.charCodeAt(i); b.set(data, 8);
    dv.setUint32(8 + data.length, (crc32(b.subarray(4, 8 + data.length)) ^ 0xffffffff) >>> 0); chunks.push(b);
  };
  const ihdr = new Uint8Array(13), dv = new DataView(ihdr.buffer); dv.setUint32(0, w); dv.setUint32(4, h); ihdr.set([bitDepth, colorType, 0, 0, 0], 8);
  chunk("IHDR", ihdr); chunk("IDAT", idat); chunk("IEND", new Uint8Array(0));
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  return Buffer.concat([Buffer.from(sig), ...chunks.map((c) => Buffer.from(c))]);
}
const raw16 = (U) => { const r = new Uint8Array(U.length * 2); for (let i = 0; i < U.length; i++) { r[2 * i] = U[i] >> 8; r[2 * i + 1] = U[i] & 0xff; } return r; };
async function altSize(U, w, h, filter, deflate) {
  const f = filterRows(raw16(U), w, h, 2, filter);
  const idat = deflate === "cs" ? await deflateZlib(f) : zlib.deflateSync(f, deflate);
  return pngFromIdat(w, h, 16, 0, idat).length;
}

// ---------- runtime comparison ----------
const condR = (r) => {
  const c = r.cond, n = c.w * c.h, R = new Float32Array(n), G = new Float32Array(n);
  if (c.half) { for (let i = 0; i < n; i++) { R[i] = halfToFloat(c.half[4 * i]); G[i] = halfToFloat(c.half[4 * i + 1]); } }
  else for (let i = 0; i < n; i++) { R[i] = c.rgba[4 * i]; G[i] = c.rgba[4 * i + 1]; }
  return { R, G, w: c.w, h: c.h, info: c.info };
};
// "interior" = away from silhouettes / depth jumps: no 4-neighbour step > 0.01 within 3 px in the 16-bit baseline (where
// banding would show; at edges a tiny input change can flip the dilate/threshold decision of a whole pixel)
function interiorOf(R, w, h) {
  const g = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = R[i];
    if ((x + 1 < w && Math.abs(R[i + 1] - v) > 0.01) || (y + 1 < h && Math.abs(R[i + w] - v) > 0.01)) g[i] = 1;
  }
  const m = new Uint8Array(w * h).fill(1), r = 3;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (g[y * w + x])
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { const yy = y + dy, xx = x + dx; if (yy >= 0 && yy < h && xx >= 0 && xx < w) m[yy * w + xx] = 0; }
  return m;
}
function diffStats(A, B, M) {
  const d = new Float32Array(A.length); let max = 0, sum = 0, imax = 0, isum = 0, n = 0, over2 = 0, over5 = 0;
  for (let i = 0; i < A.length; i++) {
    d[i] = Math.abs(A[i] - B[i]); sum += d[i]; if (d[i] > max) max = d[i];
    if (d[i] > 0.002) over2++; if (d[i] > 0.005) over5++;
    if (M && M[i]) { n++; isum += d[i]; if (d[i] > imax) imax = d[i]; }
  }
  const s = Float32Array.from(d).sort();
  return { max, mean: sum / A.length, p99: s[Math.floor(0.99 * (s.length - 1))], p999: s[Math.floor(0.999 * (s.length - 1))],
    interiorMax: imax, interiorMean: n ? isum / n : 0, interiorShare: n / A.length, shareOver002: over2 / A.length, shareOver005: over5 / A.length };
}

const files = fs.readdirSync(IN).filter((f) => f.endsWith("_depth.png")).sort();
const results = [];
for (const f of files) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(IN, f)));
  const png = await decodePng(bytes);
  const { w, h } = png;
  const U = png.data; // Uint16, 1 channel
  const short = Math.min(w, h);
  const today = bytes.length;
  const reenc = (await encodeDepthPng16(toD(U), w, h)).length; // same encoder today: should equal the file
  // distinct levels actually used
  const used = new Set(U).size;
  const base = { portrait: condR(await prepareDepth(bytes, PORTRAIT)), full: condR(await prepareDepth(bytes, FULL)) };
  for (const k of ["portrait", "full"]) base[k].M = interiorOf(base[k].R, base[k].w, base[k].h);
  const rec = { file: f, w, h, today, reenc, distinctLevels: used, variants: [], filters: {} };
  const runtimeErr = async (b) => {
    const out = {};
    for (const [k, opt] of Object.entries({ portrait: PORTRAIT, full: FULL })) {
      const c = condR(await prepareDepth(b, opt));
      const s = diffStats(c.R, base[k].R, base[k].M);
      out[k] = { ...s, px: Object.fromEntries(STRENGTHS.map((st) => [st, { max: s.max * st * MAX_SHIFT * short, mean: s.mean * st * MAX_SHIFT * short, p99: s.p99 * st * MAX_SHIFT * short, interiorMax: s.interiorMax * st * MAX_SHIFT * short }])), bits: c.info.bits, dequantized: !!c.info.dequantized };
      if (k === "portrait") out.cond = c; else out.condFull = c;
    }
    return out;
  };
  for (const kind of ["replicate", "zerolow"]) {
    for (const b of [14, 13, 12, 11, 10, 9, 8]) {
      const Q = quantize(U, b, kind);
      const enc = await encodeDepthPng16(toD(Q), w, h);
      let maxE = 0, sumE = 0; for (let i = 0; i < U.length; i++) { const e = Math.abs(Q[i] - U[i]); sumE += e; if (e > maxE) maxE = e; }
      const rt = await runtimeErr(enc);
      rec.variants.push({ name: `${b}-bit ${kind} (png16 container)`, bits: b, kind, size: enc.length, err16: { max: maxE, mean: sumE / U.length }, runtime: { portrait: rt.portrait, full: rt.full } });
      if (f.includes("cecil") && f.includes("generative") && kind === "replicate" && (b === 12 || b === 8)) { dump(`cecil_${b}in16`, rt.cond); dump(`full_cecil_${b}in16`, rt.condFull); }
    }
  }
  // true 8-bit storage: 8-bit grey PNG (= what an 8-bit WebP lossless / any browser-decoded 8-bit image carries): bits 8 -> the loader's auto de-quantize
  {
    const D = toD(U);
    const enc = await encodeGray8(D, w, h);
    let maxE = 0, sumE = 0; for (let i = 0; i < U.length; i++) { const e = Math.abs(Math.round(Math.round(U[i] / 257) * 257) - U[i]); sumE += e; if (e > maxE) maxE = e; }
    const rt = await runtimeErr(enc);
    rec.variants.push({ name: "8-bit grey PNG (real 8-bit file, loader de-quantizes)", bits: 8, kind: "gray8", size: enc.length, err16: { max: maxE, mean: sumE / U.length }, runtime: { portrait: rt.portrait, full: rt.full } });
    if (f.includes("cecil") && f.includes("generative")) { dump("cecil_gray8", rt.cond); dump("full_cecil_gray8", rt.condFull); }
    // 8-bit WITHOUT the de-quantize (what a pipeline without that filter would show): condition with dequantize off
    const png8 = await decodePng(enc);
    const src = depthFromPng(png8, { factor: Math.max(w, h) > 1024 ? Math.ceil(Math.max(w, h) / 1024) : 1 }); // = boxFactorFor(w, h, 1024)
    const c = conditionDepth(src, { ...PORTRAIT.condition, dequantize: false });
    const R = new Float32Array(c.w * c.h), G = new Float32Array(c.w * c.h); for (let i = 0; i < R.length; i++) { R[i] = c.rgba[4 * i]; G[i] = c.rgba[4 * i + 1]; }
    const s = diffStats(R, base.portrait.R, base.portrait.M);
    rec.raw8NoDequant = { ...s, px05: s.max * 0.5 * MAX_SHIFT * short, interiorPx05: s.interiorMax * 0.5 * MAX_SHIFT * short };
    if (f.includes("cecil") && f.includes("generative")) dump("cecil_gray8_nodeq", { R, G, w: c.w, h: c.h });
    rec.rg16 = (await encodeDepthRG16(D, null, w, h)).length;
  }
  if (f.includes("cecil") && f.includes("generative")) { dump("cecil_16", base.portrait); dump("full_cecil_16", base.full); }
  // filters / deflate on today's 16-bit data and on 12-bit
  for (const [lab, data] of [["16", U], ["12", quantize(U, 12, "replicate")], ["12z", quantize(U, 12, "zerolow")]]) {
    const r = {};
    for (const flt of [0, 1, 2, 3, 4, "adaptive"]) r[`filter ${flt} / CompressionStream`] = await altSize(data, w, h, flt, "cs");
    r["filter 4 / node zlib level 9"] = await altSize(data, w, h, 4, { level: 9, memLevel: 9 });
    r["adaptive / node zlib level 9"] = await altSize(data, w, h, "adaptive", { level: 9, memLevel: 9 });
    r["filter 4 / node zlib level 6 (= CS?)"] = await altSize(data, w, h, 4, { level: 6 });
    r["filter 2 / node zlib level 9"] = await altSize(data, w, h, 2, { level: 9, memLevel: 9 });
    rec.filters[lab] = r;
  }
  results.push(rec);
  console.log(f, w, h, "today", today, "reenc", reenc, "levels", used);
}

function dump(name, c) {
  fs.writeFileSync(path.join(OUT, "dump", `${name}_R.f32`), Buffer.from(c.R.buffer.slice(0)));
  fs.writeFileSync(path.join(OUT, "dump", `${name}_G.f32`), Buffer.from(c.G.buffer.slice(0)));
  fs.writeFileSync(path.join(OUT, "dump", `${name}.json`), JSON.stringify({ w: c.w, h: c.h }));
}

const strip = (r) => JSON.parse(JSON.stringify(r, (k, v) => (k === "cond" || k === "condFull" ? undefined : v)));
fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify(strip(results), null, 1));

// ---------- markdown summary ----------
const kb = (n) => (n / 1024).toFixed(0);
const total = (sel) => results.reduce((s, r) => s + sel(r), 0);
const T = total((r) => r.today);
let md = `# Depth format measurements\n\n${results.length} maps, today total ${kb(T)} KiB (re-encode with encodeDepthPng16 total ${kb(total((r) => r.reenc))} KiB).\n\n`;
md += `Px = error of the depth in parallax displacement, in px of the full-resolution image (short side), at strength 0.5 (default) / 1.0 (max): shift = strength x MAX_SHIFT(${MAX_SHIFT}) x short side x depth error (normalised depth after conditionDepth).\n\n`;
md += `| variant | total KiB | vs today | err16 max | err16 mean | portrait max px @0.5 | portrait p99.9 (depth) | portrait mean px @0.5 | full-res max px @0.5 | full-res max px @1.0 |\n|---|---|---|---|---|---|---|---|---|---|\n`;
const names = results[0].variants.map((v) => v.name);
for (const n of names) {
  const vs = results.map((r) => r.variants.find((v) => v.name === n));
  const S = vs.reduce((s, v) => s + v.size, 0);
  const mx = (sel) => Math.max(...vs.map(sel));
  const mean = (sel) => vs.reduce((s, v) => s + sel(v), 0) / vs.length;
  md += `| ${n} | ${kb(S)} | ${((S / T - 1) * 100).toFixed(1)}% | ${mx((v) => v.err16.max)} | ${mean((v) => v.err16.mean).toFixed(1)} | ${mx((v) => v.runtime.portrait.px[0.5].max).toFixed(3)} | ${mx((v) => v.runtime.portrait.p999).toExponential(2)} | ${mean((v) => v.runtime.portrait.px[0.5].mean).toFixed(4)} | ${mx((v) => v.runtime.full.px[0.5].max).toFixed(3)} | ${mx((v) => v.runtime.full.px[1].max).toFixed(3)} |\n`;
}
md += `\nRG16 (8-bit RGB, R=hi G=lo, no mask) total ${kb(total((r) => r.rg16))} KiB.\n`;
md += `\n8-bit WITHOUT the loader's de-quantize (portrait pipeline): max depth error ${Math.max(...results.map((r) => r.raw8NoDequant.max)).toFixed(4)}, max px @0.5 ${Math.max(...results.map((r) => r.raw8NoDequant.px05)).toFixed(3)}.\n`;
md += `\n## Per map\n\n| map | WxH | levels used | today KiB | 14 | 13 | 12 | 11 | 10 | 8 (png16) | 8-bit grey png |\n|---|---|---|---|---|---|---|---|---|---|---|\n`;
for (const r of results) {
  const s = (b) => kb(r.variants.find((v) => v.bits === b && v.kind === "replicate").size);
  md += `| ${r.file.replace(/-mx[0-9a-z]+-webp-[0-9a-z]+/, "")} | ${r.w}x${r.h} | ${r.distinctLevels} | ${kb(r.today)} | ${s(14)} | ${s(13)} | ${s(12)} | ${s(11)} | ${s(10)} | ${s(8)} | ${kb(r.variants.find((v) => v.kind === "gray8").size)} |\n`;
}
md += `\n## Filters / deflate (totals, KiB)\n\n| option | 16-bit | 12-bit |\n|---|---|---|\n`;
for (const k of Object.keys(results[0].filters["16"])) md += `| ${k} | ${kb(total((r) => r.filters["16"][k]))} | ${kb(total((r) => r.filters["12"][k]))} |\n`;
fs.writeFileSync(path.join(OUT, "results.md"), md);
console.log(md);
