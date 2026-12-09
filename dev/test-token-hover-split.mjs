// Hover split (owner, 2026-12-02): "Rant ma zależeć od kamery, a paralaksa w środku od myszki." The token's rim band, its frame
// and the coin's side walls follow the camera only; the mouse (pointer drive) and the breathing move only the picture inside.
// Pure Node: the look split (token-core cameraOnlyLook / motionUniforms), the coin geometry under a moving pointer, a model of the
// shader's rim weight on a round token, and the static wiring (filter uniform, coin look provider).
// Run from the module folder: node dev/test-token-hover-split.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  cameraOnlyLook, cameraEffLook, motionUniforms, uvOffset, pointerLook, cameraLook, RIM_BAND, RIM_EDGE_INSET, rimRamp, TOKEN_FS, TOKEN_FS_FRAMED
} from "../scripts/parallax/token-core.mjs";
import { cameraVector, coinGeometry, THICKNESS } from "../scripts/parallax/token-coin-core.mjs";
import { withBreath } from "../scripts/parallax/parallax-fx.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const near = (a, b, eps = 1e-12) => Math.abs(a - b) <= eps;

// a 100 px token on screen: texture 500 × 500, zoom 0.2, centred at (600, 400)
const WT = { a: 0.2, b: 0, c: 0, d: 0.2, tx: 600, ty: 400 };
const TOK = { center: { x: 1000, y: 1000 }, size: 500 };
const pointers = [];
for (let i = 0; i < 24; i++) { const an = (i / 24) * Math.PI * 2, r = 80 + (i % 4) * 90; pointers.push({ x: TOK.center.x + Math.cos(an) * r, y: TOK.center.y + Math.sin(an) * r }); }
pointers.push(null, { x: 5000, y: 5000 });

await test("camera look: pointer drive has none (the rest state); camera drive = screen place × camera amount, no breathing", () => {
  for (const p of pointers) assert.deepEqual(cameraOnlyLook("pointer", null, 0), { x: 0, y: 0 }, `pointer ${JSON.stringify(p)}`);
  assert.deepEqual(cameraOnlyLook("pointer", { x: 0.7, y: -0.2 }, 1), { x: 0, y: 0 }, "pointer drive ignores a camera look");
  const cam = cameraLook({ x: 900, y: 300 }, 1200, 900);
  for (const ampC of [0, 0.3, 1]) {
    const c = cameraOnlyLook("camera", cam, ampC);
    assert.deepEqual(c, cameraEffLook(cam, ampC, null), "the same rule as the filter's look, without the breathing");
    // the breathing moves the picture's look, never the camera look
    const breath = { x: 0.05, y: -0.03 };
    const eff = cameraEffLook(cam, ampC, breath, withBreath);
    if (ampC > 0) assert.notDeepEqual(eff, c, "breathing is in the whole look");
    assert.deepEqual(cameraOnlyLook("camera", cam, ampC), c, "and not in the camera look");
  }
});

await test("filter uniforms: mouse input changes the inside shift only; the rim band's shift is the camera's", () => {
  for (const camLook of [{ x: 0, y: 0 }, { x: 0.4, y: -0.3 }]) {
    let cam0 = null;
    for (const p of pointers) {
      const look = withBreath(pointerLook(p, TOK.center, TOK.size), camLook);
      const m = motionUniforms(look, camLook, 0.5, WT, 500, 500);
      cam0 ??= m.cam;
      assert.deepEqual(m.cam, cam0, "the rim band's shift does not move with the pointer");
      assert.deepEqual(m.cam, uvOffset(camLook, 0.5, WT, 500, 500));
      assert.deepEqual(m.off, uvOffset(look, 0.5, WT, 500, 500), "the inside follows the whole look as before");
      assert.ok(m.camLight >= 0 && m.camLight <= 1);
    }
  }
  // hovered in pointer drive: the inside moves, the rim band stays at rest, the light on the rim is the camera's (none)
  const m = motionUniforms({ x: 0.8, y: 0 }, { x: 0, y: 0 }, 0.5, WT, 500, 500);
  assert.ok(Math.hypot(m.off.x, m.off.y) > 0.01 && m.cam.x === 0 && m.cam.y === 0 && m.camLight === 0);
  // camera drive without breathing: both shifts are equal (the shader then skips the rim taps), full light
  const c = motionUniforms({ x: 0.3, y: 0.2 }, { x: 0.3, y: 0.2 }, 0.5, WT, 500, 500);
  assert.deepEqual(c.off, c.cam); assert.equal(c.camLight, 1);
  // at rest: nothing moves, light share 1 (no division by zero)
  assert.deepEqual(motionUniforms({ x: 0, y: 0 }, { x: 0, y: 0 }, 0.5, WT, 500, 500).camLight, 1);
});

await test("coin walls: the same geometry for every pointer position (pointer drive, with and without map-parallax's lean)", () => {
  for (const mapLean of [null, { x: -0.3, y: 0.5 }]) {
    let g0 = null;
    for (const p of pointers) {
      const ownCamera = cameraOnlyLook("pointer", null, 0);   // what token-parallax hands the coins (v.camLook())
      const V = cameraVector(mapLean, mapLean ? null : ownCamera);
      const g = coinGeometry(WT, 500, 500, 0.5, 0.5, THICKNESS.thick, V);
      g0 ??= g;
      assert.deepEqual(g.verts, g0.verts, `walls still for pointer ${JSON.stringify(p)}`);
      assert.deepEqual([g.edge, g.shadow, g.D], [g0.edge, g0.shadow, g0.D]);
    }
  }
  // the old provider (the whole, mouse-driven look) did move them: the split matters
  const a = coinGeometry(WT, 500, 500, 0.5, 0.5, THICKNESS.thick, cameraVector(null, pointerLook(pointers[0], TOK.center, TOK.size)));
  const b = coinGeometry(WT, 500, 500, 0.5, 0.5, THICKNESS.thick, cameraVector(null, pointerLook(pointers[6], TOK.center, TOK.size)));
  assert.notDeepEqual(a.D, b.D);
  // camera drive: the walls follow the camera amount, never the breathing
  const cam = { x: 0.5, y: 0.1 };
  const g1 = coinGeometry(WT, 500, 500, 0.5, 0.5, THICKNESS.thick, cameraVector(null, cameraOnlyLook("camera", cam, 1)));
  assert.ok(near(g1.D.x, -0.5 * g1.T) && near(g1.D.y, (0.55 - 0.1) * g1.T), JSON.stringify(g1.D));
});

await test("rim weight model (the shader's taps on a round token): 0 on the ring, 1 inside, monotone between", () => {
  // JS model of TOKEN_FS rimW for a disc token filling its square texture (radius 0.5 in uv), alpha 1 inside
  const [lo, hi] = rimRamp();
  const ss = (x) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
  const alpha = (u, v) => (u < 0 || v < 0 || u > 1 || v > 1 ? 0 : Math.hypot(u - 0.5, v - 0.5) <= 0.5 ? 1 : 0);
  const w = (d) => {   // d = distance from the outline (share of the side), along +x from the left edge
    const u = d, v = 0.5;
    let s = 0;
    for (let k = 0; k < RIM_BAND.taps; k++) { const an = (k * 2 * Math.PI) / RIM_BAND.taps; s += alpha(u + Math.cos(an) * RIM_BAND.outer, v + Math.sin(an) * RIM_BAND.outer); }
    return ss(s / RIM_BAND.taps);
  };
  for (const d of [0.005, 0.03, 0.06, 0.08]) assert.ok(w(d) < 0.05, `ring at ${d}: ${w(d)}`);
  for (const d of [0.14, 0.2, 0.35, 0.5]) assert.equal(w(d), 1, `inside at ${d}`);
  let prev = -1;
  for (let d = 0; d <= 0.5; d += 0.0025) { const x = w(d); assert.ok(x >= prev - 1e-9, `monotone at ${d}`); prev = x; }
  assert.ok(lo > 0.5 && lo < hi && hi < 1);
  assert.deepEqual([RIM_BAND.inner, RIM_BAND.outer, RIM_BAND.taps], [0.09, 0.13, 16]);
});

await test("rim weight past the token's edge (owner 2026-12-06): a full-bleed picture has no rim band; a shaped token keeps its ring", () => {
  // JS model of TOKEN_FS rimW: plain program = a tap past the edge reads the token RIM_EDGE_INSET inside it; framed = clear
  const [lo, hi] = rimRamp();
  const ss = (x) => { const t = Math.min(1, Math.max(0, (x - lo) / (hi - lo))); return t * t * (3 - 2 * t); };
  const cl = (x) => Math.min(1 - RIM_EDGE_INSET, Math.max(RIM_EDGE_INSET, x));
  const w = (alpha, u, v, framed) => {
    let s = 0;
    for (let k = 0; k < RIM_BAND.taps; k++) {
      const an = (k * 2 * Math.PI) / RIM_BAND.taps, tu = u + Math.cos(an) * RIM_BAND.outer, tv = v + Math.sin(an) * RIM_BAND.outer;
      if (framed) { if (tu >= 0 && tv >= 0 && tu <= 1 && tv <= 1) s += alpha(tu, tv); } else s += alpha(cl(tu), cl(tv));
    }
    return ss(s / RIM_BAND.taps);
  };
  const full = () => 1;                                                  // an opaque portrait used as a token (no ring)
  const disc = (u, v) => (Math.hypot(u - 0.5, v - 0.5) <= 0.48 ? 1 : 0);   // a round token with a transparent border
  for (const d of [0.002, 0.03, 0.06, 0.1, 0.2]) {
    assert.equal(w(full, d, 0.5, false), 1, `full-bleed edge at ${d}: the mouse moves it`);
    assert.equal(w(full, d, d, false), 1, `full-bleed corner at ${d}`);
    if (d < RIM_BAND.outer) assert.ok(w(full, d, 0.5, true) < 1, `framed rule (outside = clear) still has a band at ${d}`);
  }
  for (const d of [0.025, 0.05, 0.08]) assert.ok(w(disc, d, 0.5, false) < 0.05, `round token's ring at ${d} stays camera-only`);
  for (const d of [0.2, 0.35, 0.5]) assert.equal(w(disc, d, 0.5, false), 1, `round token inside at ${d}`);
  assert.ok(RIM_EDGE_INSET > 0 && RIM_EDGE_INSET < 0.05);
  // GLSL: the plain program clamps the tap, the framed one keeps the in-token test
  const plain = TOKEN_FS.slice(TOKEN_FS.indexOf("float rimW("), TOKEN_FS.indexOf("bool in01("));
  assert.match(plain, /#ifdef FRAMED\n\s*if \(t\.x >= 0\.0 && t\.y >= 0\.0 && t\.x <= 1\.0 && t\.y <= 1\.0\) s \+= inpOr\(t, vec4\(1\.0\)\)\.a;\n#else\n\s*s \+= inpOr\(clamp\(t, 0\.0100, 0\.9900\), vec4\(1\.0\)\)\.a;\n#endif/);
});

await test("Tokenizer frame drawn back on top (owner 2026-12-06): no rim band inside the frame; reads past the picture take its edge", () => {
  // the frame (uHasFrame) is the rim and is composited unmoved: the art moves with the whole look up to the frame's inner edge
  const rim = TOKEN_FS_FRAMED.slice(TOKEN_FS_FRAMED.indexOf("float rimW("), TOKEN_FS_FRAMED.indexOf("bool in01("));
  assert.match(rim, /if \(uOff == uCam\.xy\) return 1\.0;\n#ifdef FRAMED\n\s*if \(uHasFrame > 0\.5\) return 1\.0;\n#endif\n/, "before any tap");
  assert.ok(rim.indexOf("uHasFrame") < rim.indexOf("for (int k"), "no taps for a drawn frame");
  // without a drawable frame the band rule stays (the frame then moves with the picture and the band keeps it still)
  assert.match(rim, /if \(t\.x >= 0\.0 && t\.y >= 0\.0 && t\.x <= 1\.0 && t\.y <= 1\.0\) s \+= inpOr\(t, vec4\(1\.0\)\)\.a;/);
  // a shifted read under the frame past the picture's edge: the picture's edge (was vec4(0): fell back to the unmoved colour)
  assert.match(TOKEN_FS_FRAMED, /vec4 underFrame\(vec2 t, vec4 c\)\{ return frameA\(t\) > 0\.002 \? texture2D\(uInner, clamp\(dUv\(t\), 0\.0, 1\.0\)\) : c; \}/);
  // the composite's own picture under the frame still reads "none" outside the picture
  assert.match(TOKEN_FS_FRAMED, /vec4 innerAt\(vec2 t\)\{ vec2 q = dUv\(t\); return in01\(q\) \? texture2D\(uInner, q\) : vec4\(0\.0\); \}/);
  // the plain program has none of it
  assert.doesNotMatch(TOKEN_FS.replace(/#ifdef FRAMED[\s\S]*?#(else|endif)/g, ""), /uHasFrame|uInner/);
});

await test("GLSL: one new uniform; the march, the hole fill and the light use the pixel's mix; no taps when camera = look", () => {
  for (const fs of [TOKEN_FS, TOKEN_FS_FRAMED]) {
    assert.match(fs, /uniform vec3 uCam;/);
    assert.match(fs, /vec2 gOff;/);
    assert.match(fs, /float rw = rimW\(uv\);\s*gOff = mix\(uCam\.xy, uOff, rw\);\s*float hit, hitH;\s*float h = march\(uv,/, "the pixel's shift is set before the march");
    assert.match(fs, /if \(uOff == uCam\.xy\) return 1\.0;/, "camera drive without breathing / rest: no extra reads");
    assert.match(fs, /for \(int k = 0; k < 16; k\+\+\) \{/);
    assert.match(fs, /float stretch = 1\.0 \+ dot\(gOff, grad\);/);
    assert.match(fs, /float travel = length\(gOff \/ uDTexel\)/);
    assert.match(fs, /float lk = mix\(uCam\.z, 1\.0, rw\);\s*rgb = fxLightRim\([^;]*uLook, uLight \* lk, uRim \* lk,/);
    // 2026-12-09: clearAround (a cut-out token's clear pixels) uses the whole shift on purpose: a cut-out has no rim band (gOff = uOff)
    const noClear = fs.replace(/bool clearAround\(vec2 uv\)\{[\s\S]*?\n\}\n/, "");
    assert.ok(noClear.length < fs.length, "clearAround found");
    assert.doesNotMatch(noClear, /dot\(uOff|length\(uOff|- uOff \*/, "no ray, stretch or hole fill on the whole shift alone");
  }
  const tokFs = TOKEN_FS.split("\n").filter((l) => /^uniform /.test(l)).map((l) => l.split(/\s+/)[2].replace(";", ""));
  assert.equal(tokFs.filter((n) => n === "uCam").length, 1);
});

await test("wiring: the filter sets uCam from motionUniforms; the coins get the camera look, never effLook", () => {
  const tp = read("scripts/parallax/token-parallax.mjs");
  assert.match(tp, /uCam: new Float32Array\(\[0, 0, 1\]\),/);
  // 2026-12-09: a token leaning like the map takes mapLeanUniforms (test-token-lean.mjs); every other token motionUniforms as before
  assert.match(tp, /\(\{ off, cam, camLight \} = ml \?\? motionUniforms\(look, v\.camLook\(\), v\.strength, wt, o\.width, o\.height\)\);/);
  assert.match(tp, /u\.uCam\[0\] = cam\.x; u\.uCam\[1\] = cam\.y; u\.uCam\[2\] = camLight;/);
  assert.match(tp, /camLook\(\) \{\s*return cameraOnlyLook\(this\.drive, this\.drive === "camera" \? this\.cameraLook\(\) : null, this\.ampC\);/);
  assert.match(tp, /registerTokenCoins\(\{ look: \(t\) => \{ const v = views\.get\(t\); return v\?\.status === "ready" && v\.filter \? v\.camLook\(\) : null; \} \}\);/);
  assert.doesNotMatch(tp, /registerTokenCoins\(\{ look: [^\n]*effLook/, "the walls never take the mouse-driven look");
  assert.doesNotMatch(tp, /\buvOffset\(/, "one place builds the shifts (motionUniforms)");
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
