// D230 check (2026-12-01): the module's NEW default writers (encodeDepthPng16 / encodeDepthRG16: 12 bits replicated, filter
// Up) on the 6 real maps of ./in/maps: size against today's file and against the measurement (REPORT.md: 12-bit replicate
// + filter 2 / CompressionStream = 3512 KiB of 7272), and the error through the module's own runtime pipeline
// (prepareDepth, portrait RGBA16F and full resolution float32) against today's 16-bit file. Reuses measure.mjs' method.
// Run: node dev/depth-format/verify-d230.mjs   (writes out/verify-d230.json)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeDepthPng16, encodeDepthRG16 } from "../../scripts/depth/post.mjs";
import { decodePng, pngInfo } from "../../scripts/img/png.mjs";
import { prepareDepth, MAX_SHIFT } from "../../scripts/parallax/parallax-core.mjs";
import { halfToFloat } from "../../scripts/img/half.mjs";
import { inflateSync } from "node:zlib";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const IN = path.join(HERE, "in", "maps"), OUT = path.join(HERE, "out");
const PORTRAIT = { maxSide: 1024, condition: { dilatePx: 2, normalBlurPx: 0, normals: "guided" }, half: true };
const FULL = { maxSide: 0, condition: { dilatePx: 2, normalBlurPx: 0, normals: "guided" }, half: false };
const condR = (c0) => {
  const c = c0.cond, n = c.w * c.h, R = new Float32Array(n);
  if (c.half) for (let i = 0; i < n; i++) R[i] = halfToFloat(c.half[4 * i]);
  else for (let i = 0; i < n; i++) R[i] = c.rgba[4 * i];
  return { R, w: c.w, h: c.h };
};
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
const filters = (bytes) => {
  const info = pngInfo(bytes), b = Buffer.from(bytes), idat = [];
  for (let o = 8; o < b.length;) { const len = b.readUInt32BE(o); if (b.toString("latin1", o + 4, o + 8) === "IDAT") idat.push(b.subarray(o + 8, o + 8 + len)); o += 12 + len; }
  const raw = inflateSync(Buffer.concat(idat)), st = raw.length / info.h;
  return [...new Set(Array.from({ length: info.h }, (_, y) => raw[y * st]))];
};

const rows = [];
let T = 0, N = 0, NRG = 0;
for (const f of fs.readdirSync(IN).filter((x) => x.endsWith("_depth.png")).sort()) {
  const bytes = new Uint8Array(fs.readFileSync(path.join(IN, f)));
  const png = await decodePng(bytes);
  const { w, h } = png, U = png.data, short = Math.min(w, h);
  const D = Float32Array.from(U, (v) => v / 65535);
  const enc = await encodeDepthPng16(D, w, h);
  const rg = await encodeDepthRG16(D, null, w, h);
  const back = await decodePng(enc);
  let maxE = 0, sumE = 0, levels = new Set();
  for (let i = 0; i < U.length; i++) { const e = Math.abs(back.data[i] - U[i]); sumE += e; if (e > maxE) maxE = e; levels.add(back.data[i]); }
  const rt = {};
  for (const [k, opt] of Object.entries({ portrait: PORTRAIT, full: FULL })) {
    const a = condR(await prepareDepth(bytes, opt)), b = condR(await prepareDepth(enc, opt)), M = interiorOf(a.R, a.w, a.h);
    let mx = 0, imx = 0, sum = 0;
    for (let i = 0; i < a.R.length; i++) { const d = Math.abs(a.R[i] - b.R[i]); sum += d; if (d > mx) mx = d; if (M[i] && d > imx) imx = d; }
    rt[k] = { interiorPx05: imx * 0.5 * MAX_SHIFT * short, interiorPx10: imx * MAX_SHIFT * short, anyPx05: mx * 0.5 * MAX_SHIFT * short, meanPx05: (sum / a.R.length) * 0.5 * MAX_SHIFT * short };
  }
  T += bytes.length; N += enc.length; NRG += rg.length;
  rows.push({ file: f, w, h, today: bytes.length, now: enc.length, pct: (enc.length / bytes.length - 1) * 100, rg16: rg.length, header: [back.bitDepth, back.colorType], filters: filters(enc), levels: levels.size, err16: { max: maxE, mean: sumE / U.length }, runtime: rt });
  console.log(`${f.replace(/-mx[0-9a-z]+-webp-[0-9a-z]+/, "")}: ${(bytes.length / 1024).toFixed(0)} -> ${(enc.length / 1024).toFixed(0)} KiB (${((enc.length / bytes.length - 1) * 100).toFixed(1)}%), err16 max ${maxE} mean ${(sumE / U.length).toFixed(2)}, levels ${levels.size}, filters ${filters(enc)}, portrait interior max px @0.5 ${rt.portrait.interiorPx05.toFixed(3)} @1 ${rt.portrait.interiorPx10.toFixed(3)}, full ${rt.full.interiorPx05.toFixed(3)} / ${rt.full.interiorPx10.toFixed(3)}, any-pixel ${rt.portrait.anyPx05.toFixed(2)}`);
}
const sum = { today: T, now: N, pct: (N / T - 1) * 100, rg16: NRG, measured12up: 3512 * 1024 };
console.log(`TOTAL ${(T / 1024).toFixed(0)} -> ${(N / 1024).toFixed(0)} KiB (${sum.pct.toFixed(1)}%; REPORT 12-bit replicate + filter 2: 3512 KiB = -51.7%); RG16 now ${(NRG / 1024).toFixed(0)} KiB (was 8035)`);
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, "verify-d230.json"), JSON.stringify({ sum, rows }, null, 1));
