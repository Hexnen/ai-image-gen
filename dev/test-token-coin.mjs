// Thick tokens ("żetony"): the pure rules (scripts/parallax/token-coin-core.mjs) and the strings. Pure Node.
// Run from the module folder: node dev/test-token-coin.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  THICKNESS, THICKNESS_DEFAULT, REST, GAIN, COIN_TEXTURES, VERTEX_FLOATS, EXTRA_FLOATS, MIN_T_PX, MIN_STEPS, MAX_STEPS,
  thicknessOf, unitDisc, coinVector, screenSize, screenToUv, stepsFor, coinGeometry, quadOnScreen, fadeIn, cameraVector,
  coinFragment, COIN_VS
} from "../scripts/parallax/token-coin-core.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
/** PIXI-like world matrix: rotation r, scale sx/sy, translation. */
const mat = (r = 0, sx = 1, sy = 1, tx = 0, ty = 0) => ({ a: Math.cos(r) * sx, b: Math.sin(r) * sx, c: -Math.sin(r) * sy, d: Math.cos(r) * sy, tx, ty });
const apply = (m, x, y) => ({ x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty });

test("thickness: setting values, junk = default, off = 0", () => {
  assert.equal(thicknessOf("off"), 0);
  assert.equal(thicknessOf("medium"), THICKNESS.medium);
  assert.equal(thicknessOf("bogus"), THICKNESS[THICKNESS_DEFAULT]);
  assert.equal(thicknessOf(undefined), THICKNESS[THICKNESS_DEFAULT]);
  assert.ok(THICKNESS.thin < THICKNESS.medium && THICKNESS.medium < THICKNESS.thick);
});

test("edge vector: rest shows the side at the bottom; the side goes AGAINST the camera vector; V is clamped to the disc", () => {
  const r = coinVector(10, { x: 0, y: 0 });
  near(r.x, 10 * REST.x); near(r.y, 10 * REST.y);
  assert.ok(r.y > 0);
  // the map leans outward to the right (token right of the centre): the side shows towards the centre (left)
  const l = coinVector(10, { x: 1, y: 0 });
  near(l.x, -10 * GAIN); near(l.y, 10 * REST.y);
  const big = coinVector(10, { x: 5, y: 0 });
  near(big.x, l.x);
  const z = coinVector(-3, { x: 1, y: 1 }); near(z.x, 0); near(z.y, 0);
  assert.deepEqual(unitDisc({ x: "junk" }), { x: 0, y: 0 });
});

test("camera vector: map-parallax lean wins, else ai-gen's own look, else 0", () => {
  assert.deepEqual(cameraVector({ x: 0.2, y: 0 }, { x: -1, y: 0 }), { x: 0.2, y: 0 });
  assert.deepEqual(cameraVector(null, { x: 0, y: 0.3 }), { x: 0, y: 0.3 });
  assert.deepEqual(cameraVector(null, null), { x: 0, y: 0 });
  const c = cameraVector({ x: 3, y: 4 }, null);
  near(Math.hypot(c.x, c.y), 1);
});

test("screen -> token uv: identity, scale, rotation and mirror round-trip; degenerate = null", () => {
  for (const m of [mat(), mat(0, 2, 2), mat(0.7, 1.5, 1.5), mat(Math.PI / 2, -1, 1), mat(-1.2, 0.5, -0.8)]) {
    const v = { x: 7, y: -3 }, ow = 200, oh = 100;
    const u = screenToUv(v, m, ow, oh);
    const back = { x: m.a * u.x * ow + m.c * u.y * oh, y: m.b * u.x * ow + m.d * u.y * oh };
    near(back.x, v.x, 1e-9); near(back.y, v.y, 1e-9);
  }
  assert.equal(screenToUv({ x: 1, y: 1 }, { a: 0, b: 0, c: 0, d: 0 }, 10, 10), null);
  const s = screenSize(mat(0.3, 2, 3), 100, 50);
  near(s.w, 200); near(s.h, 150);
});

test("geometry: the quad holds the token, the bottom face and the blurred shadow; corners map through the matrix", () => {
  const m = mat(0, 1, 1, 500, 400), ow = 100, oh = 100;
  const g = coinGeometry(m, ow, oh, 0.5, 0.5, 0.07, { x: 0, y: 0 });
  near(g.T, 7);
  near(g.D.y, 7 * REST.y);
  const [u0, v0, u1, v1] = g.uv;
  assert.ok(u0 <= 0 && v0 <= 0 && u1 >= 1 && v1 >= 1);
  assert.ok(v1 >= 1 + g.edge.y, "the bottom face fits");
  assert.ok(v1 >= 1 + g.shadow.y + g.rad.y && u1 >= 1 + g.shadow.x + g.rad.x, "the shadow fits");
  const tl = apply(m, (u0 - 0.5) * ow, (v0 - 0.5) * oh), br = apply(m, (u1 - 0.5) * ow, (v1 - 0.5) * oh);
  near(g.verts[0], tl.x); near(g.verts[1], tl.y); near(g.verts[4], br.x); near(g.verts[5], br.y);
  // TL, TR, BR, BL
  assert.ok(g.verts[2] > g.verts[0] && g.verts[5] > g.verts[3] && g.verts[6] < g.verts[4]);
  // a leaning camera to the upper left: the side and its quad go down-right
  const l = coinGeometry(m, ow, oh, 0.5, 0.5, 0.07, { x: -1, y: -1 });
  assert.ok(l.edge.x > 0 && l.edge.y > g.edge.y);
  assert.ok(l.uv[2] > g.uv[2]);
});

test("geometry: rotated token keeps the side in SCREEN space (down at rest), zoomed scales T, tiny / degenerate = null", () => {
  const m = mat(Math.PI / 2, 1, 1, 0, 0), ow = 100, oh = 100;
  const g = coinGeometry(m, ow, oh, 0.5, 0.5, 0.07, { x: 0, y: 0 });
  // the edge in uv, back to screen: straight down
  const s = { x: m.a * g.edge.x * ow + m.c * g.edge.y * oh, y: m.b * g.edge.x * ow + m.d * g.edge.y * oh };
  near(s.x, 0, 1e-9); near(s.y, 7 * REST.y, 1e-9);
  const z = coinGeometry(mat(0, 2, 2), ow, oh, 0.5, 0.5, 0.07, { x: 0, y: 0 });
  near(z.T, 14);
  // the uv shift stays the same share of the token when zoomed (the side scales with the token)
  near(z.edge.y, g.edge.y === undefined ? 0 : coinGeometry(mat(), ow, oh, 0.5, 0.5, 0.07, { x: 0, y: 0 }).edge.y);
  assert.equal(coinGeometry(mat(0, 0.05, 0.05), ow, oh, 0.5, 0.5, 0.07, { x: 0, y: 0 }), null, `T < ${MIN_T_PX} px`);
  assert.equal(coinGeometry(mat(), ow, oh, 0.5, 0.5, 0, { x: 0, y: 0 }), null);
  assert.equal(coinGeometry(null, ow, oh, 0.5, 0.5, 0.07, null), null);
});

test("steps, screen test, fade", () => {
  assert.equal(stepsFor(0), MIN_STEPS);
  assert.equal(stepsFor(20), 10);
  assert.equal(stepsFor(1e6), MAX_STEPS);
  assert.ok(quadOnScreen([-10, -10, 5, -10, 5, 5, -10, 5], 100, 100));
  assert.ok(!quadOnScreen([-50, -50, -10, -50, -10, -10, -50, -10], 100, 100));
  assert.ok(!quadOnScreen([110, 0, 150, 0, 150, 50, 110, 50], 100, 100));
  assert.equal(fadeIn(0), 0); assert.equal(fadeIn(1e9), 1); near(fadeIn(200, 400), 0.5);
});

test("GLSL: one coin function per texture unit, a dispatch over all, varyings match, steps bounded", () => {
  const fs = coinFragment(COIN_TEXTURES);
  assert.ok(fs.startsWith("#version 300 es"));
  for (let i = 0; i < COIN_TEXTURES; i++) {
    assert.ok(fs.includes(`vec4 coin${i}()`), `coin${i}`);
    assert.ok(fs.includes(`uSamplers[${i}]`));
    assert.ok(fs.includes(`c = coin${i}();`), `dispatch ${i}`);
  }
  assert.ok(!fs.includes("coin4"));
  assert.ok(fs.includes(`uniform sampler2D uSamplers[${COIN_TEXTURES}]`));
  assert.ok(!/#[^v]/.test(fs.replace(/#version 300 es/, "")), "no template marks left");
  const one = coinFragment(1);
  assert.ok(one.includes("c = coin0();") && !one.includes("coin1"));
  for (const v of ["vUv", "vTextureId", "vEdge", "vShadow", "vRad", "vFrame", "vMisc"]) {
    assert.ok(COIN_VS.includes(`out vec2 ${v}`) || COIN_VS.includes(`out float ${v}`) || COIN_VS.includes(`out vec4 ${v}`), v);
    assert.ok(fs.includes(` ${v};`), `fs ${v}`);
  }
  assert.equal(VERTEX_FLOATS, 5 + EXTRA_FLOATS);
  // attribute floats in the VS = the packed vertex size
  const sizes = { float: 1, vec2: 2, vec4: 4 };
  let n = 0;
  for (const m of COIN_VS.matchAll(/^in (float|vec2|vec4) /gm)) n += sizes[m[1]];
  assert.equal(n, VERTEX_FLOATS);
});

test("runtime wiring: attributes packed in the VS order; settings keys in en + pl", () => {
  const rt = read("scripts/parallax/token-coin.mjs");
  const order = [...rt.matchAll(/addAttribute\("(\w+)"/g)].map((m) => m[1]);
  const vsOrder = [...COIN_VS.matchAll(/^in \w+ (\w+);/gm)].map((m) => m[1]);
  assert.deepEqual(order, vsOrder);
  const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
  const keys = ["AIIMG.TokenCoin.Setting.Name", "AIIMG.TokenCoin.Setting.Hint", "AIIMG.TokenCoin.ClientOff.Name", "AIIMG.TokenCoin.ClientOff.Hint",
    ...Object.keys(THICKNESS).map((k) => `AIIMG.TokenCoin.Thickness.${k[0].toUpperCase()}${k.slice(1)}`)];
  for (const k of keys) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  const tp = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.ok(tp.includes("registerCoinSettings();") && tp.includes("registerTokenCoins({"), "wired into token-parallax");
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; } catch (e) { console.error(`FAIL ${name}`); throw e; }
}
console.log(`test-token-coin: ${passed}/${tests.length} passed`);
