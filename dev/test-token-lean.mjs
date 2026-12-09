// 2026-12-09 (owner: "Te tokeny powinny defaultowo mieć wychylenie mapy, z możliwością nadpisania"): cut-out tokens lean with the
// MAP's camera by default (moinens-map-parallax api.tokenTilt, soft link), each token / prototype token can override it. This
// checks the pure parts (token-core cleanLean / followsMap / mapLeanUniforms), that framed / round / full tokens keep the exact old
// uv offsets (uvOffset against a frozen copy of the formula before this change), the physical match with map-parallax's own lean
// (its tokens.mjs leanTilt / rigidShift, when that module sits next to this one), and the wiring (source pins).
// Pure Node: NO Foundry, NO network. Run from the module folder: node dev/test-token-lean.mjs
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);

const F = class {};
globalThis.foundry ??= {};
foundry.data ??= { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F } };
foundry.utils ??= { escapeHTML: (s) => s, getRoute: (p) => `/${p}` };
globalThis.game ??= { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };

const core = await import("../scripts/parallax/token-core.mjs");
const { cleanLean, followsMap, mapLeanUniforms, uvOffset, screenToUv, shortSide, motionUniforms, LEAN_MODES, LEAN_HEIGHT_DEFAULT, LEAN_HEIGHT_RANGE, LEAN_FLAG, LEAN_HEIGHT_FLAG } = core;
const { MAX_SHIFT, clampLook } = await import("../scripts/parallax/parallax-core.mjs");
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// the uv offset exactly as it was before 2026-12-09 (frozen copy, the reference for "framed / round / full tokens unchanged")
function oldUvOffset(look, strength, wt, origW, origH) {
  if (!wt || !(origW > 0 && origH > 0)) return { x: 0, y: 0 };
  const l = clampLook(Number(look?.x) || 0, Number(look?.y) || 0);
  const sw = Math.hypot(wt.a, wt.b) * origW, sh = Math.hypot(wt.c, wt.d) * origH;
  const px = Math.min(1, Math.max(0, strength)) * MAX_SHIFT * Math.min(sw, sh);
  const vx = l.x * px, vy = l.y * px;
  const det = wt.a * wt.d - wt.b * wt.c;
  if (!det || !Number.isFinite(det)) return { x: 0, y: 0 };
  const lx = (wt.d * vx - wt.c * vy) / det, ly = (-wt.b * vx + wt.a * vy) / det;
  return { x: lx / origW, y: ly / origH };
}
const mat = (rot, sx, sy) => { const c = Math.cos(rot), s = Math.sin(rot); return { a: c * sx, b: s * sx, c: -s * sy, d: c * sy }; };
let seed = 7;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

await test("uvOffset / motionUniforms: bit-identical to the formula before the change (framed, round, full tokens keep their motion)", () => {
  for (let i = 0; i < 2000; i++) {
    const wt = i % 50 === 0 ? { a: 0, b: 0, c: 0, d: 0 } : mat(rnd() * 7 - 3.5, (rnd() < 0.2 ? -1 : 1) * (0.05 + rnd() * 3), 0.05 + rnd() * 3);
    const look = { x: rnd() * 3 - 1.5, y: rnd() * 3 - 1.5 }, s = rnd() * 1.2 - 0.1, w = 10 + rnd() * 900, h = 10 + rnd() * 900;
    assert.deepEqual(uvOffset(look, s, wt, w, h), oldUvOffset(look, s, wt, w, h));
    const cam = { x: rnd() - 0.5, y: rnd() - 0.5 }, m = motionUniforms(look, cam, s, wt, w, h);
    assert.deepEqual(m.off, oldUvOffset(look, s, wt, w, h));
    assert.deepEqual(m.cam, oldUvOffset(cam, s, wt, w, h));
  }
  assert.deepEqual(uvOffset({ x: 1, y: 0 }, 0.5, null, 100, 100), { x: 0, y: 0 });
});

await test("cleanLean: junk / missing = auto with the default height; strings from the form are read and snapped", () => {
  for (const raw of [undefined, null, 5, "x", {}, { [LEAN_FLAG]: "fly", [LEAN_HEIGHT_FLAG]: "abc" }, { [LEAN_HEIGHT_FLAG]: null }, { [LEAN_HEIGHT_FLAG]: "" }]) {
    assert.deepEqual(cleanLean(raw), { mode: "", height: LEAN_HEIGHT_DEFAULT }, JSON.stringify(raw));
  }
  assert.deepEqual(LEAN_MODES, ["", "map", "own"]);
  assert.deepEqual(cleanLean({ [LEAN_FLAG]: "map", [LEAN_HEIGHT_FLAG]: "1.23" }), { mode: "map", height: 1.25 });
  assert.deepEqual(cleanLean({ [LEAN_FLAG]: "own", [LEAN_HEIGHT_FLAG]: 99 }), { mode: "own", height: LEAN_HEIGHT_RANGE[1] });
  assert.equal(cleanLean({ [LEAN_HEIGHT_FLAG]: -4 }).height, LEAN_HEIGHT_RANGE[0]);
});

await test("followsMap: auto = cut-out pictures only (framed / round / full keep their drive); 'map' any token; 'own' none", () => {
  for (const s of ["cutout"]) assert.equal(followsMap("", s), true);
  for (const s of ["round", "full", "framed", "", undefined]) assert.equal(followsMap("", s), false, String(s));
  for (const s of ["cutout", "round", "full", "framed"]) { assert.equal(followsMap("map", s), true); assert.equal(followsMap("own", s), false); }
});

await test("mapLeanUniforms: the top leans tilt × height × the shorter side (screen px), through the token's transform; the rim takes it too", () => {
  const W = 200, H = 400;                        // a 1 × 2 car picture
  for (const wt of [mat(0, 0.5, 0.5), mat(0.7, 1.3, 1.3), mat(Math.PI, -0.8, 0.8)]) {
    const tilt = { x: 0.08, y: -0.03 }, h = 0.5, side = shortSide(wt, W, H);
    const m = mapLeanUniforms(tilt, h, null, 0.5, wt, W, H);
    const want = screenToUv(tilt.x * h * side, tilt.y * h * side, wt, W, H);
    near(m.off.x, want.x); near(m.off.y, want.y);
    assert.deepEqual(m.cam, m.off, "no breathing: rim band = picture");
    // back to screen: the uv offset maps onto the screen shift
    const sx = wt.a * m.off.x * W + wt.c * m.off.y * H, sy = wt.b * m.off.x * W + wt.d * m.off.y * H;
    near(sx, tilt.x * h * side, 1e-6); near(sy, tilt.y * h * side, 1e-6);
    // the equivalent look (light amount) = the token drive's look for the same shift at this strength
    const eq = clampLook((tilt.x * h) / (0.5 * MAX_SHIFT), (tilt.y * h) / (0.5 * MAX_SHIFT));
    near(m.look.x, eq.x); near(m.look.y, eq.y);
    assert.equal(m.camLight, 1);
  }
  // twice the height = twice the lean; no tilt = no shift; a degenerate transform = none
  const wt = mat(0, 1, 1), a = mapLeanUniforms({ x: 0.05, y: 0 }, 0.5, null, 0.5, wt, 100, 100), b = mapLeanUniforms({ x: 0.05, y: 0 }, 1, null, 0.5, wt, 100, 100);
  near(b.off.x, 2 * a.off.x);
  assert.deepEqual(mapLeanUniforms({ x: 0, y: 0 }, 0.5, null, 0.5, wt, 100, 100).off, { x: 0, y: 0 });
  assert.deepEqual(mapLeanUniforms({ x: 0.1, y: 0.1 }, 0.5, null, 0.5, { a: 0, b: 0, c: 0, d: 0 }, 100, 100).off, { x: 0, y: 0 });
  // breathing adds to the picture inside, not to the rim band
  const br = { x: 0.2, y: 0 }, c = mapLeanUniforms({ x: 0.05, y: 0 }, 0.5, br, 0.5, wt, 100, 100);
  near(c.off.x, a.off.x + uvOffset(br, 0.5, wt, 100, 100).x); near(c.cam.x, a.off.x);
});

// map-parallax's own lean (soft: the module sits next to this one in Data/modules; skipped when it does not)
const mapTokensUrl = new URL("../../moinens-map-parallax/scripts/tokens.mjs", import.meta.url);
await test("physically like the map: a token leans as much as a map thing of its height at its place, ×3 when the scene goes 0.1 → 0.3", async () => {
  if (!existsSync(fileURLToPath(mapTokensUrl))) { console.log("     (moinens-map-parallax not next to this module: skipped)"); return; }
  const mp = await import(mapTokensUrl.href);
  const { RELIEF_SQUARES } = await import(new URL("../../moinens-map-parallax/scripts/light.mjs", import.meta.url).href);
  const { leanFor } = await import(new URL("../../moinens-map-parallax/scripts/core.mjs", import.meta.url).href);
  assert.equal(typeof mp.leanTilt, "function", "map-parallax gives the tilt");
  const sw = 1920, sh = 1080, c = { x: sw / 2, y: sh / 2 }, grid = 100, zoom = 0.6, sqPx = grid * zoom;
  const p = { x: 1500, y: 300 };                // the token's drawn centre (screen px)
  const wt = mat(0, zoom * 7 * grid / 512, zoom * 7 * grid / 512), W = 512, H = 512;   // a 7 × 7 helicopter, 512 px picture
  const lean = (strength) => leanFor({ strength, grid, zoom, capShare: 0.06, sw, sh });
  const shiftPx = (strength, height) => {
    const f = lean(strength), m = mapLeanUniforms(mp.leanTilt(p, c, f.kz, f.cap, sqPx), height, null, 0.5, wt, W, H);
    return { x: wt.a * m.off.x * W + wt.c * m.off.y * H, y: wt.b * m.off.x * W + wt.d * m.off.y * H };
  };
  const s3 = shiftPx(0.3, 0.5), s1 = shiftPx(0.1, 0.5);
  // a thing on the map as tall as the token's top (0.5 × 7 squares = 3.5 squares = 3.5 / RELIEF_SQUARES units) leans the same
  const f = lean(0.3), dh = (0.5 * 7) / RELIEF_SQUARES, L = { x: f.kz * (p.x - c.x), y: f.kz * (p.y - c.y) };
  near(s3.x, L.x * dh, 1e-6, "x"); near(s3.y, L.y * dh, 1e-6, "y");
  assert.ok(s3.x > 0 && s3.y < 0, "away from the screen centre, like the map");
  near(s3.x / s1.x, 3, 1e-9, "follows the scene's strength");
  // zooming in (below the cap): the lean relative to the token's size stays (a camera, not a hover effect)
  const z2 = 1, f2 = leanFor({ strength: 0.3, grid, zoom: z2, capShare: 0.06, sw, sh }), wt2 = mat(0, z2 * 7 * grid / 512, z2 * 7 * grid / 512);
  assert.ok(f2.kz < f2.cap / Math.hypot(sw / 2, sh / 2) - 1e-6, "below the cap");
  const m2 = mapLeanUniforms(mp.leanTilt(p, c, f2.kz, f2.cap, grid * z2), 0.5, null, 0.5, wt2, W, H);
  const rel1 = Math.hypot(s3.x, s3.y) / shortSide(wt, W, H), rel2 = Math.hypot(m2.off.x * W * wt2.a, m2.off.y * H * wt2.d) / shortSide(wt2, W, H);
  near(rel2, rel1, 1e-9, "same share of the token at zoom 0.6 and 1");
});

await test("wiring: cut-out views take the map's tilt (api.tokenTilt) while the map leans; everything else keeps motionUniforms", () => {
  const src = read("scripts/parallax/token-parallax.mjs");
  assert.match(src, /const tilt = v\.mapTilt\(\);/);
  assert.match(src, /const ml = tilt \? mapLeanUniforms\(tilt, v\.lean\.height, v\.breath, v\.strength, wt, o\.width, o\.height\) : null;/);
  assert.match(src, /const look = ml \? ml\.look : v\.effLook\(\);/);
  assert.match(src, /\(\{ off, cam, camLight \} = ml \?\? motionUniforms\(look, v\.camLook\(\), v\.strength, wt, o\.width, o\.height\)\);/);
  assert.match(src, /if \(!mapLive \|\| !this\.followsMap\(\)\) return null;/, "no map lean without the map's frames or for other tokens");
  assert.match(src, /followsMap\(\) \{ return this\.status === "ready" && followsMap\(this\.lean\.mode, this\.shape\); \}/);
  assert.match(src, /if \(mapLive && this\.followsMap\(\)\) \{ this\.filter\.enabled = true; return; \}/);
  assert.match(src, /mapApi\(\)\?\.tokenTilt\?\.\(this\.token\)/, "soft link through token-coin's mapApi (no second copy)");
  assert.match(src, /s\.onFrame\(\(surface\) => \{/);
  assert.match(src, /Hooks\.on\("renderPrototypeTokenConfig", forms\.prototypeConfigField\);/);
  assert.match(read("scripts/parallax/token-coin.mjs"), /export function mapApi\(\) \{/);
  const cfg = read("scripts/parallax/token-parallax-config.mjs");
  assert.match(cfg, /sel\.name = `flags\.\$\{MODULE_ID\}\.\$\{LEAN_FLAG\}`;/);
  assert.match(cfg, /name: `flags\.\$\{MODULE_ID\}\.\$\{LEAN_HEIGHT_FLAG\}`/);
  for (const f of ["lang/en.json", "lang/pl.json"]) {
    const j = JSON.parse(read(f));
    for (const k of ["Label", "Hint", "Auto", "Map", "Own", "HeightLabel", "HeightHint"]) assert.ok(j[`AIIMG.TokenParallax.Lean.${k}`], `${f} ${k}`);
  }
});

console.log(`test-token-lean: ${passed} passed`);
