// Drift v4 (2026-12-09, a real paint: gpt-image-2.5, Comic, central perspective, 2416x1744, the alleys scene): the
// measurement read the painted picture as 4.5 % larger and a third of a square off and moved it back, though it lay on its
// schematic within a fifth of a square (an edge check against the schematic as sent: x scale 1.000, y 1.002, 0.19 squares
// up); the strips the moved picture left at the edges showed the unmoved picture under it (a doubled north wall, a doubled
// road). Root causes: the walls-only reference (footprints black, tops grey) let the picture's other strong lines (the kerb
// under a row of walls, a wall top's outer ink line) pull the fit larger, and the fine level only looked +-1 coarse px and
// +-1 % around the coarse proposals, so it kept the coarse level's error. v4: the reference is the painter's schematic
// without words, ruler and lights (DRIFT_REF), compared edges to edges; each proposal climbs to its own fine fit; the scale
// counts in a fit's cost; the strips are filled with the moved picture's own edge (driftEdges).
// Replayed on 25 real pairs (raw / applied paints with their schematics; scratchpad drift4/replay2.mjs): every flat and
// perspective alleys, motte, bank and hangar paint stays within 0.1 square and 1.5 % (not moved); the seven paints of the
// first real run keep their drifts (0.35-1.25 squares up, 1-7.5 % larger, six moved as before); this one now reads 0.30
// squares up, 1.5 % smaller (was 0.34 / -0.27 / 1.045). No Foundry, no network, no paid calls. Run: node dev/test-sketch-drift4.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, i18n: { has: () => false, localize: (k) => k, format: (k) => k } };

const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const { readPng } = await import("./png-node.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const pairs = JSON.parse(fs.readFileSync(new URL("./fixtures/drift-real/pairs.json", import.meta.url), "utf8"));
const load = (name) => {
  const { square, ref = name } = pairs[name];
  const a = readPng(new URL(`./fixtures/drift-real/${ref}.ref.png`, import.meta.url)), b = readPng(new URL(`./fixtures/drift-real/${name}.paint.png`, import.meta.url));
  return { a, b, square };
};
const inSquares = (d, square) => ({ ...d, sx: d.dx / square, sy: d.dy / square });

/** The flow's correction on a raw RGBA picture: the picture drawn with undoDrift (bilinear; a px is drawn where its whole
 *  neighbourhood lies in the picture, else left clear), then driftEdges' copies (nearest, as the flow draws them). */
function corrected(px, W, H, d) {
  const [a, , , e, tx, ty] = Fr.undoDrift(d, W, H);
  const out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const qx = (x - tx) / a, qy = (y - ty) / e;
    if (qx < 0 || qy < 0 || qx > W - 1 || qy > H - 1) continue;
    const x0 = Math.floor(qx), y0 = Math.floor(qy), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), fx = qx - x0, fy = qy - y0;
    for (let c = 0; c < 3; c++) {
      const g = (i, j) => px[(j * W + i) * 4 + c];
      out[(y * W + x) * 4 + c] = (g(x0, y0) * (1 - fx) + g(x1, y0) * fx) * (1 - fy) + (g(x0, y1) * (1 - fx) + g(x1, y1) * fx) * fy;
    }
    out[(y * W + x) * 4 + 3] = 255;
  }
  for (const [sx, sy, sw, sh, dx, dy, dw, dh] of Fr.driftEdges(d, W, H).copies) {
    const from = Uint8ClampedArray.from(out);   // (a canvas drawn onto itself reads its state before the copy)
    for (let y = dy; y < dy + dh; y++) for (let x = dx; x < dx + dw; x++) {
      const i = ((sy + Math.floor(((y - dy) * sh) / dh)) * W + sx + Math.floor(((x - dx) * sw) / dw)) * 4, o = (y * W + x) * 4;
      for (let c = 0; c < 4; c++) out[o + c] = from[i + c];
    }
  }
  return out;
}

await test("v4: the real Comic perspective paint (read as 4.5 % larger and moved) gets a small, correct correction", () => {
  const { a, b, square } = load("alleys-comic-persp-2");
  const d = inSquares(Fr.measureDrift(a.px, b.px, a.w, a.h, { square }), square);
  assert.ok(d.confident, `measured (margin ${d.margin})`);
  // the schematic check: about a fifth to a third of a square up, the size within 1.5 %
  assert.ok(Math.abs(d.sx) < 0.15 && d.sy < -0.15 && d.sy > -0.45, `shift (${d.sx.toFixed(2)}, ${d.sy.toFixed(2)})`);
  assert.ok(d.scale >= 0.975 && d.scale <= 1.005, `scale ${d.scale} (the old reading: 1.045)`);
});

await test("v4: moved back with driftEdges, that picture measures as undrifted, and every px of it is drawn (nothing left clear)", () => {
  const { a, b, square } = load("alleys-comic-persp-2");
  const d = Fr.measureDrift(a.px, b.px, a.w, a.h, { square });
  assert.ok(d.used);
  const fixed = corrected(b.px, b.w, b.h, d);
  for (let i = 3; i < fixed.length; i += 4) assert.equal(fixed[i], 255, `px ${(i - 3) / 4} left clear`);
  const again = inSquares(Fr.measureDrift(a.px, fixed, a.w, a.h, { square }), square);
  assert.ok(!again.used && Math.hypot(again.sx, again.sy) < 0.12 && Math.abs(again.scale - 1) < 0.01, `after: ${JSON.stringify(again)}`);
  assert.ok(again.zero > d.zero, `fits its schematic better unmoved (${again.zero} > ${d.zero})`);
});

await test("v4: the other real fixtures: the aligned alleys paints are not moved; the first run's house (1.2 squares up) still is", () => {
  for (const name of ["alleys-ink-flat", "alleys-comic-persp"]) {
    const { a, b, square } = load(name);
    const d = inSquares(Fr.measureDrift(a.px, b.px, a.w, a.h, { square }), square);
    assert.ok(d.confident && !d.used && Math.hypot(d.sx, d.sy) < 0.15 && Math.abs(d.scale - 1) < 0.01, `${name}: (${d.sx.toFixed(2)}, ${d.sy.toFixed(2)}, ${d.scale})`);
  }
  const { a, b, square } = load("house-drift");
  const h = inSquares(Fr.measureDrift(a.px, b.px, a.w, a.h, { square }), square);
  assert.ok(h.used && Math.abs(h.sy + 1.2) < 0.15 && Math.abs(h.sx) < 0.25 && h.scale > 1.02 && h.scale < 1.06, `house: (${h.sx.toFixed(2)}, ${h.sy.toFixed(2)}, ${h.scale})`);
});

await test("driftEdges: for any drift searched, the moved picture's whole px plus the copies cover the map; copies read only drawn px", () => {
  const W = 300, H = 200, sq = 12;
  for (const scale of [0.9, 0.97, 1, 1.03, 1.045, 1.12]) for (const dx of [-2.5, 0, 1.7]) for (const dy of [-2.5, 0, 0.4, 2.5]) {
    const d = { dx: dx * sq, dy: dy * sq, scale }, tag = JSON.stringify(d);
    const { x0, y0, x1, y1, copies } = Fr.driftEdges(d, W, H);
    const [a, , , e, tx, ty] = Fr.undoDrift(d, W, H);
    // whole px: inside the moved picture by a px (the smoothing blends its own edge px)
    assert.ok(x0 >= Math.min(W, tx + 1) - 1e-9 && y0 >= Math.min(H, ty + 1) - 1e-9 && x1 <= Math.max(0, a * W + tx - 1) + 1e-9 && y1 <= Math.max(0, e * H + ty - 1) + 1e-9, tag);
    const drawn = new Uint8Array(W * H);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) drawn[y * W + x] = 1;
    for (const [sx, sy, sw, sh, ddx, ddy, dw, dh] of copies) {
      for (let y = sy; y < sy + sh; y++) for (let x = sx; x < sx + sw; x++) assert.equal(drawn[y * W + x], 1, `${tag}: a copy reads an undrawn px (${x}, ${y})`);
      for (let y = ddy; y < ddy + dh; y++) for (let x = ddx; x < ddx + dw; x++) drawn[y * W + x] = 1;
    }
    assert.ok(drawn.every((v) => v === 1), `${tag}: a px left uncovered`);
    // the copies stretch one px row / column over a strip no deeper than the move leaves (plus that px)
    const deep = Math.max(...copies.map((c) => (c[2] === 1 ? c[6] : c[7])), 0);
    assert.ok(deep <= Math.ceil(Math.max(tx, ty, W - (a * W + tx), H - (e * H + ty), 0)) + 1, `${tag}: strip ${deep} px`);
  }
});

await test("flow: the moved picture is drawn on an empty map (never over the unmoved one), the strips from driftEdges with smoothing off", () => {
  const flow = src("scripts/sketch/sketch-flow.mjs");
  const at = flow.indexOf("if (d.used) {"), body = flow.slice(at, flow.indexOf("c = fixed;", at));
  assert.ok(at > 0 && body.length > 0);
  const lines = body.split(/\r?\n/).map((l) => l.trim());
  const draws = lines.filter((l) => /drawImage\(/.test(l));
  assert.deepEqual(draws, ["fctx.drawImage(c, 0, 0);", "for (const copy of driftEdges(d, W, H, aW, aH).copies) fctx.drawImage(fixed, ...copy);"]);
  assert.ok(body.indexOf("setTransform(...undoDrift(") < body.indexOf("fctx.drawImage(c, 0, 0)"), "the picture only through the undo transform");
  assert.ok(body.indexOf("imageSmoothingEnabled = false") < body.indexOf("driftEdges("), "the edge copies unsmoothed");
});

console.log(`${passed} sketch drift v4 tests passed`);
