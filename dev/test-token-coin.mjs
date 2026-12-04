// Thick tokens ("żetony"): the pure rules (scripts/parallax/token-coin-core.mjs) and the strings. Pure Node.
// Run from the module folder: node dev/test-token-coin.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  THICKNESS, THICKNESS_DEFAULT, REST, GAIN, COIN_TEXTURES, VERTEX_FLOATS, EXTRA_FLOATS, MIN_T_PX, MIN_STEPS, MAX_STEPS,
  thicknessOf, unitDisc, coinVector, screenSize, screenToUv, stepsFor, coinGeometry, quadOnScreen, fadeIn, cameraVector,
  coinFragment, COIN_VS, SIDE_COLORS, SIDE_COLOR_DEFAULT, SIDE_HEX_DEFAULT, SIDE_SHAPES, SIDE_SHAPE_DEFAULT, COIN_FLAGS, EDGE_BAND,
  sideColorOf, sideShapeOf, parseHex, resolveSide, edgeBand, meanColor, pictureColors, sideRgb, profileAt, profileInset, coinThickness
} from "../scripts/parallax/token-coin-core.mjs";
import { suggestHex } from "../scripts/shared/color/index.mjs";
import { existsSync } from "node:fs";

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

test("lift (map-parallax's own shift of one coin thickness) replaces the camera part T · GAIN · V; the rest view stays", () => {
  const T = 10, lift = { x: 1.5, y: -0.5 };
  const d = coinVector(T, { x: 1, y: 0 }, REST, GAIN, lift);
  near(d.x, T * REST.x - 1.5); near(d.y, T * REST.y + 0.5);
  assert.deepEqual(coinVector(0, null, REST, GAIN, lift), { x: 0, y: 0 });
  // bug 2026-12-03 ("rim tańczy"): a 0.07-square coin on 100 px squares at zoom 1 under the map's capped lean (64.8 px per
  // height unit, 2.2 squares per unit) swings 64.8 × 0.07 / 2.2 = 2.06 px; the unit lean made it T = 7 px (3.4×)
  const L = 64.8, t = 0.07 / 2.2;
  const m = mat(0, 1, 1, 500, 500), ow = 100, oh = 100;
  const old = coinGeometry(m, ow, oh, 0.5, 0.5, 0.07, { x: 1, y: 0 });
  const fixed = coinGeometry(m, ow, oh, 0.5, 0.5, 0.07, { x: 1, y: 0 }, "straight", (TT) => ({ x: L * (TT / 100) / 2.2, y: 0 }));
  near(old.D.x, -7, 1e-9);
  near(fixed.D.x, -L * t, 1e-9);
  near(fixed.D.y, old.D.y, 1e-9);
  assert.ok(Math.abs(old.D.x / fixed.D.x - 3.4) < 0.05);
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
  for (const v of ["vUv", "vTextureId", "vEdge", "vShadow", "vRad", "vFrame", "vMisc", "vSide", "vIns"]) {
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

test("map-parallax height: the drawn coin's T is coinThickness; liftSquares hands it on in squares; mapLift starts at the foot", () => {
  near(coinThickness(mat(0.4, 2, 1.5), 100, 100, 0.07), 0.07 * 150, 1e-9, "a share of the smaller screen side");
  assert.equal(coinThickness(mat(), 100, 100, 0), 0);
  const m = mat(0.2, 1.3, 1.3, 50, 60);
  near(coinGeometry(m, 100, 80, 0.5, 0.5, 0.1, { x: 0, y: 0 }).T, coinThickness(m, 100, 80, 0.1), 1e-12, "one formula");
  const rt = read("scripts/parallax/token-coin.mjs");
  assert.ok(rt.includes("liftSquares: (token) =>"));
  assert.ok(rt.includes("coinThickness(mesh.worldTransform, o.width, o.height, share) / zoom / grid"), "T / zoom / grid, as mapLift's liftHeight(T / zoom / grid)");
  assert.ok(rt.includes("s.tokenFoot?.(token) ?? s.tokenHeight?.(token)"), "the side starts at the foot (no double count)");
  assert.ok(rt.includes("if (noCoin(mesh)) { counters.skipped++; continue; }"), "drawn and lifted tokens: the same test");
});

test("runtime wiring: attributes packed in the VS order; settings keys in en + pl", () => {
  const rt = read("scripts/parallax/token-coin.mjs");
  const order = [...rt.matchAll(/addAttribute\("(\w+)"/g)].map((m) => m[1]);
  const vsOrder = [...COIN_VS.matchAll(/^in \w+ (\w+);/gm)].map((m) => m[1]);
  assert.deepEqual(order, vsOrder);
  const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
  const keys = ["AIIMG.TokenCoin.Color.Name", "AIIMG.TokenCoin.Color.Hint", "AIIMG.TokenCoin.Hex.Name", "AIIMG.TokenCoin.Hex.Hint",
    "AIIMG.TokenCoin.Shape.Name", "AIIMG.TokenCoin.Shape.Hint", "AIIMG.TokenCoin.Token.Inherit", "AIIMG.TokenCoin.Token.ColorHint",
    ...SIDE_COLORS.map((k) => `AIIMG.TokenCoin.Color.${k[0].toUpperCase()}${k.slice(1)}`),
    ...Object.keys(SIDE_SHAPES).map((k) => `AIIMG.TokenCoin.Shape.${k[0].toUpperCase()}${k.slice(1)}`),
    "AIIMG.TokenCoin.Setting.Name", "AIIMG.TokenCoin.Setting.Hint", "AIIMG.TokenCoin.ClientOff.Name", "AIIMG.TokenCoin.ClientOff.Hint",
    ...Object.keys(THICKNESS).map((k) => `AIIMG.TokenCoin.Thickness.${k[0].toUpperCase()}${k.slice(1)}`)];
  for (const k of keys) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  const tp = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.ok(tp.includes("registerCoinSettings();") && tp.includes("registerTokenCoins({"), "wired into token-parallax");
});

// ------------------------------------------------------------------ side colour and shape (2026-12-02)

/** A w × h RGBA picture: a disc of radius r whose outer `ring` px are colour rim, the inside colour fill. */
function disc(w, h, r, ring, rim, fill) {
  const a = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const d = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2), i = (y * w + x) * 4;
    if (d > r) continue;
    const c = d > r - ring ? rim : fill;
    a[i] = c[0]; a[i + 1] = c[1]; a[i + 2] = c[2]; a[i + 3] = 255;
  }
  return a;
}
const hexOf = (c) => `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`;

test("side: defaults (primary, rim), token flags over the world, junk = inherit, chosen hex only from the token's own pick", () => {
  assert.equal(SIDE_COLOR_DEFAULT, "primary");
  assert.equal(SIDE_SHAPE_DEFAULT, "rim");
  assert.deepEqual(resolveSide(null, {}), { color: "primary", hex: SIDE_HEX_DEFAULT, shape: "rim" }, "a token with nothing stored gets primary");
  assert.equal(sideColorOf("bogus"), "primary"); assert.equal(sideShapeOf("toString"), "rim"); assert.equal(sideShapeOf(undefined), "rim");
  const W = { color: "average", hex: "#112233", shape: "bevel" };
  assert.deepEqual(resolveSide({}, W), { color: "average", hex: "#112233", shape: "bevel" });
  assert.deepEqual(resolveSide({ [COIN_FLAGS.color]: "", [COIN_FLAGS.shape]: "" }, W), { color: "average", hex: "#112233", shape: "bevel" }, "'' = like the world");
  assert.deepEqual(resolveSide({ [COIN_FLAGS.color]: "edge", [COIN_FLAGS.shape]: "rim" }, W), { color: "edge", hex: "#112233", shape: "rim" });
  assert.equal(resolveSide({ [COIN_FLAGS.color]: "custom", [COIN_FLAGS.hex]: "#abcdef" }, W).hex, "#abcdef");
  assert.equal(resolveSide({ [COIN_FLAGS.hex]: "#abcdef" }, { ...W, color: "custom" }).hex, "#112233", "inherited custom = the world's hex");
  assert.equal(resolveSide({ [COIN_FLAGS.color]: "custom", [COIN_FLAGS.hex]: "red" }, W).hex, "#112233", "bad hex = the world's");
  assert.equal(resolveSide({ [COIN_FLAGS.color]: "nope", [COIN_FLAGS.shape]: "nope" }, W).shape, "bevel");
  assert.equal(resolveSide({}, { hex: "zz" }).hex, SIDE_HEX_DEFAULT);
  assert.deepEqual(parseHex("#ff8000"), [1, 128 / 255, 0]); assert.deepEqual(parseHex("0f0"), [0, 1, 0]);
  assert.equal(parseHex("#12345"), null); assert.equal(parseHex(null), null);
});

test("edge band: only opaque pixels within the band of the outline (a clear pixel or the picture's border) stay", () => {
  const w = 40, h = 40, a = disc(w, h, 18, 0, [0, 0, 0], [9, 9, 9]);
  const b = edgeBand(a, w, h, 3);
  const at = (x, y) => b[(y * w + x) * 4 + 3];
  assert.equal(at(20, 20), 0, "centre cleared");
  assert.equal(at(20, 3), 255, "next to the outline kept");
  assert.equal(at(20, 8), 0, "deeper than the band cleared");
  assert.equal(a[(20 * w + 20) * 4 + 3], 255, "input untouched");
  // a fully opaque square: its border is the outline
  const sq = new Uint8ClampedArray(w * h * 4).fill(255), bs = edgeBand(sq, w, h, 2);
  assert.equal(bs[(0 * w + 20) * 4 + 3], 255); assert.equal(bs[(1 * w + 20) * 4 + 3], 255);
  assert.equal(bs[(20 * w + 20) * 4 + 3], 0);
  let kept = 0; for (let i = 3; i < bs.length; i += 4) if (bs[i]) kept++;
  assert.ok(kept > 4 * (w - 2) && kept < 4 * w * 3, `band of a square ~2 px: ${kept}`);
});

test("primary = suggestHex's first colour of the EDGE band, not of the whole picture; fallbacks edge average, then picture average", () => {
  const w = 96, h = 96, rim = [200, 150, 20], fill = [30, 120, 200];
  const a = disc(w, h, 46, Math.round(EDGE_BAND * w) + 1, rim, fill);
  const c = pictureColors(a, w, h);
  assert.equal(c.primary, "#c89614", "the rim's colour");
  assert.equal(suggestHex(a, w, h, { count: 1 })[0], "#1e78c8", "the whole picture would give the fill");
  assert.equal(hexOf(c.edgeAverage), "#c89614");
  const avg = meanColor(a, w, h);
  assert.ok(avg[2] > avg[0], "the picture average leans to the (larger) fill");
  assert.deepEqual(sideRgb({ color: "primary" }, c), parseHex("#c89614"));
  assert.deepEqual(sideRgb({ color: "average" }, c), c.average);
  assert.deepEqual(sideRgb({ color: "custom", hex: "#102030" }, null), parseHex("#102030"));
  assert.equal(sideRgb({ color: "edge" }, c), null, "edge = the stretched pixels");
  assert.deepEqual(sideRgb({ color: "primary" }, { primary: "", edgeAverage: [0.1, 0.2, 0.3], average: [1, 1, 1] }), [0.1, 0.2, 0.3], "no primary -> edge average");
  assert.deepEqual(sideRgb({ color: "primary" }, { primary: "", edgeAverage: null, average: [1, 1, 1] }), [1, 1, 1]);
  assert.equal(sideRgb({ color: "primary" }, null), null, "an unreadable picture -> the edge pixels");
  const clear = pictureColors(new Uint8ClampedArray(16 * 16 * 4), 16, 16);
  assert.deepEqual([clear.primary, clear.edgeAverage, clear.average], ["", null, null]);
});

test("profiles: straight is flat; the others start and end inset, reach the full outline, stay in range and are continuous", () => {
  for (let s = 0; s <= 1; s += 0.05) assert.deepEqual(profileAt("straight", s), { w: 0, nz: 0 });
  for (const k of ["rounded", "bevel", "rim"]) {
    let prev = profileAt(k, 0), minW = 1;
    assert.ok(prev.w > 0.99 && prev.nz > 0, `${k}: top inset, facing up`);
    assert.ok(profileAt(k, 1).w > 0.99 && profileAt(k, 1).nz < 0, `${k}: bottom inset, facing down`);
    for (let i = 1; i <= 200; i++) {
      const p = profileAt(k, i / 200);
      assert.ok(p.w >= -1e-9 && p.w <= 1 + 1e-9 && p.nz >= -1 && p.nz <= 1, k);
      assert.ok(Math.abs(p.w - prev.w) < 0.2, `${k}: continuous at ${i / 200}`);
      minW = Math.min(minW, p.w); prev = p;
    }
    near(minW, 0, 1e-9, `${k}: reaches the outline`);
  }
  near(profileAt("rounded", 0.5).w, 0); near(profileAt("rounded", 0.5).nz, 0);
  assert.deepEqual(profileAt("bevel", 0.5), { w: 0, nz: 0 }, "bevel: a straight band in the middle");
  near(profileAt("bevel", 0.15).w, 0.5); near(profileAt("bevel", 0.15).nz, Math.SQRT1_2);
  assert.deepEqual(profileAt("rim", 0.5), { w: 0, nz: 0 });
  assert.ok(SIDE_SHAPES.rim.depth < SIDE_SHAPES.bevel.depth && SIDE_SHAPES.bevel.depth < SIDE_SHAPES.rounded.depth);
  assert.deepEqual(Object.values(SIDE_SHAPES).map((x) => x.id), [0, 1, 2, 3]);
});

test("profile inset: depth × T over the half size per axis, 0 for straight, capped; carried by coinGeometry", () => {
  assert.deepEqual(profileInset("straight", 10, { w: 100, h: 100 }), { x: 0, y: 0 });
  const r = profileInset("rounded", 10, { w: 100, h: 200 });
  near(r.x, (0.5 * 10) / 50); near(r.y, (0.5 * 10) / 100);
  assert.deepEqual(profileInset("rounded", 1000, { w: 10, h: 10 }), { x: 0.5, y: 0.5 });
  assert.deepEqual(profileInset("bevel", 0, { w: 10, h: 10 }), { x: 0, y: 0 });
  const m = mat(0, 2, 2, 300, 300), g0 = coinGeometry(m, 100, 100, 0.5, 0.5, 0.07, { x: 0, y: 0 }, "straight");
  assert.equal(g0.shapeId, 0); assert.deepEqual(g0.ins, { x: 0, y: 0 }, "straight: no inset");
  const g = coinGeometry(m, 100, 100, 0.5, 0.5, 0.07, { x: 0, y: 0 }, "bevel");
  assert.equal(g.shapeId, SIDE_SHAPES.bevel.id);
  near(g.ins.x, (SIDE_SHAPES.bevel.depth * g.T) / 100, 1e-12);
  assert.deepEqual(g.uv, g0.uv, "a profile only goes in: the quad is the same");
  const fs = coinFragment(2);
  assert.ok(fs.includes("vec2 profUv(") && fs.includes("vec3 profShade(") && fs.includes("C1(uv - vEdge * s, s)"));
});

test("the colours come from the shared moinen-color library (scripts/shared/color/), no local sampler copy", () => {
  assert.ok(!existsSync(new URL("../scripts/parallax/color-sample.mjs", import.meta.url)), "the old copy of Talking Heads' sampler is gone");
  assert.match(read("scripts/parallax/token-coin-core.mjs"), /from "\.\.\/shared\/color\/index\.mjs";/);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; } catch (e) { console.error(`FAIL ${name}`); throw e; }
}
console.log(`test-token-coin: ${passed}/${tests.length} passed`);
