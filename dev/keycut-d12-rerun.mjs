// Offline rerun of the D12 cutout comparison (dev/ux-character-flow.md §12.7): the cut checks + local spill repair of
// scripts/keycut/keycut-core.mjs on the pictures the paid D12 test already made. No Foundry, no network, no API calls.
// Prints per picture the metrics and the decision before (report.json of the run = the code at D12) and after (this
// checkout): pass / repaired / fallback (ToonOut) with the reason. With --png also writes small before/after crops
// (_rerun-<p>-<name>.png: rows = bare chroma cut, repaired cut; columns = original, on black, on a checkerboard) into
// the D12 folder.
// Run from the module folder: node dev/keycut-d12-rerun.mjs [d12Folder] [--png]
import fs from "node:fs";
import path from "node:path";
import { readPng, writePng } from "./png-node.mjs";
import { keyCutout, alphaCut, judgeFirstCut } from "../scripts/keycut/keycut-core.mjs";

const args = process.argv.slice(2);
const DIR = args.find((a) => !a.startsWith("--")) ?? "C:/Users/santa/AppData/Local/FoundryVTT-20/Data/ai-image-gen/_keycut-test/2026-11-30-06-31";
const PNG = args.includes("--png");
const report = JSON.parse(fs.readFileSync(path.join(DIR, "report.json"), "utf8"));
// D12 crops worth looking at (x, y, w, h in the 1024×1536 pictures)
const CROPS = {
  "p5-B-openai26": [["hand", 700, 860, 324, 340], ["pockets", 840, 950, 120, 80, 5]],
  "p2-B-openai26": [["temple", 180, 330, 200, 220], ["sliver", 270, 370, 70, 150, 4]],
  "p1-B-openai26": [["hair", 30, 800, 220, 160]]
};

const decide = (r) => (r.ok ? (r.repaired ? "repaired" : "pass") : `fallback:${judgeFirstCut(r).reason}`);
const oldDecide = (it) => (it.error ? `error` : it.ok ? "pass" : `fallback:${it.reason}`);
const fmt = (m) => (m ? Object.entries(m).map(([k, v]) => `${k} ${v}`).join(", ") : "");

function crop(rgba, w, x0, y0, cw, ch) {
  const out = new Uint8ClampedArray(cw * ch * 4);
  for (let y = 0; y < ch; y++) out.set(rgba.subarray(((y0 + y) * w + x0) * 4, ((y0 + y) * w + x0 + cw) * 4), y * cw * 4);
  return out;
}
/** Flatten straight-alpha RGBA on black (bg 0) or a 8 px checkerboard (bg 1). */
function flat(c, cw, ch, bg) {
  const o = new Uint8ClampedArray(c.length);
  for (let i = 0; i < cw * ch; i++) {
    const x = i % cw, y = (i - x) / cw;
    const b = bg === 0 ? 0 : ((x >> 3) + (y >> 3)) % 2 ? 200 : 255;
    const a = c[i * 4 + 3] / 255;
    for (let k = 0; k < 3; k++) o[i * 4 + k] = Math.round(c[i * 4 + k] * a + b * (1 - a));
    o[i * 4 + 3] = 255;
  }
  return o;
}
async function sheet(file, tiles, cw, ch, scale = 2) {
  // tiles: rows of [rgba crop] ; each tile scaled up `scale`× (nearest), 4 px gaps
  const rows = tiles.length, cols = tiles[0].length, G = 4;
  const W = cols * cw * scale + (cols - 1) * G, H = rows * ch * scale + (rows - 1) * G;
  const o = new Uint8ClampedArray(W * H * 4).fill(255);
  tiles.forEach((row, r) => row.forEach((t, c) => {
    for (let y = 0; y < ch * scale; y++) for (let x = 0; x < cw * scale; x++) {
      const s = (Math.floor(y / scale) * cw + Math.floor(x / scale)) * 4, d = ((r * (ch * scale + G) + y) * W + c * (cw * scale + G) + x) * 4;
      o[d] = t[s]; o[d + 1] = t[s + 1]; o[d + 2] = t[s + 2]; o[d + 3] = 255;
    }
  }));
  await writePng(file, o, W, H);
}

const rows = [];
for (const it of report.items) {
  if (!it.path) continue;
  const file = path.join(DIR, path.basename(it.path));
  if (!fs.existsSync(file)) { rows.push({ pic: `p${it.portrait} ${it.road}`, before: oldDecide(it), after: "missing file" }); continue; }
  const { w, h, px } = readPng(file);
  const t0 = performance.now();
  let r, bare = null;
  if (it.road.startsWith("B-")) {
    r = keyCutout(px, w, h, { key: it.key ?? "cyan" });
    bare = keyCutout(px, w, h, { key: it.key ?? "cyan", repair: false });
  } else r = alphaCut(px, w, h);
  const ms = Math.round(performance.now() - t0);
  rows.push({ pic: `p${it.portrait} ${it.road}`, before: oldDecide(it), bareNow: bare ? decide(bare) : "", after: decide(r), ms, old: fmt(it.checks), now: fmt(r.m) });
  const name = `p${it.portrait}-${it.road}`;
  if (PNG && CROPS[name] && bare?.rgba && r.rgba) {
    for (const [tag, x, y, cw, ch, sc = 2] of CROPS[name]) {
      const o = crop(px, w, x, y, cw, ch), b = crop(bare.rgba, w, x, y, cw, ch), a = crop(r.rgba, w, x, y, cw, ch);
      const out = path.join(DIR, `_rerun-p${it.portrait}-${tag}.png`);
      await sheet(out, [[o, flat(b, cw, ch, 0), flat(b, cw, ch, 1)], [o, flat(a, cw, ch, 0), flat(a, cw, ch, 1)]], cw, ch, sc);
      console.log(`wrote ${out}`);
    }
  }
}
console.log("\npicture            | D12 decision (old code)  | bare chroma now        | after (repair + new checks) | ms");
for (const r of rows) console.log(`${r.pic.padEnd(18)} | ${String(r.before).padEnd(24)} | ${String(r.bareNow).padEnd(22)} | ${String(r.after).padEnd(27)} | ${r.ms}`);
console.log("\nmetrics (old = report.json, now = this checkout):");
for (const r of rows) console.log(`${r.pic}\n   old: ${r.old || "-"}\n   now: ${r.now || "-"}`);
