// ParallaxRenderer asks the GPU limits once per renderer (Talking Heads wave-1 perf, item P6: getParameter is a
// synchronous GPU round trip, ~2 ms per texture upload). Run from the module folder: node dev/test-parallax-gl-params.mjs
import assert from "node:assert/strict";
import { ParallaxRenderer } from "../scripts/parallax/parallax-gl.mjs";

let passed = 0;
const test = (name, fn) => { try { fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; } };

function fakeGl({ lost = false } = {}) {
  const calls = { getParameter: 0, getExtension: 0, aniso: [] };
  const ext = { MAX_TEXTURE_MAX_ANISOTROPY_EXT: "MAXANI", TEXTURE_MAX_ANISOTROPY_EXT: "ANI" };
  const gl = new Proxy({ MAX_TEXTURE_SIZE: "MTS", TEXTURE_2D: "T2D" }, { get: (t, k) => {
    if (k in t) return t[k];
    if (k === "isContextLost") return () => gl.__lost;
    if (k === "__lost") return lost;
    if (k === "getParameter") return (p) => { calls.getParameter++; if (gl.__lost) return null; return p === "MTS" ? 16384 : p === "MAXANI" ? 16 : 0; };
    if (k === "getExtension") return (n) => { calls.getExtension++; return gl.__lost ? null : n === "EXT_texture_filter_anisotropic" ? ext : {}; };
    if (k === "getShaderParameter" || k === "getProgramParameter") return () => true;
    if (k === "texParameterf") return (_t, p, v) => { if (p === "ANI") calls.aniso.push(v); };
    if (typeof k === "symbol") return undefined;
    return () => ({});
  } });
  return { gl, calls, setLost: (v) => { Object.defineProperty(gl, "__lost", { value: v, configurable: true }); } };
}

test("maxTextureSize: one getParameter per renderer", () => {
  const { gl, calls } = fakeGl();
  const r = new ParallaxRenderer({}, gl);
  const before = calls.getParameter;
  assert.equal(r.maxTextureSize, 16384);
  assert.equal(r.maxTextureSize, 16384);
  assert.equal(r.maxTextureSize, 16384);
  assert.equal(calls.getParameter - before, 1);
});

test("setImage: the anisotropy extension and its limit are asked once, the filter is still set on every texture (capped at 8)", () => {
  const { gl, calls } = fakeGl();
  const r = new ParallaxRenderer({}, gl);
  const p0 = calls.getParameter, e0 = calls.getExtension;
  for (let i = 0; i < 4; i++) r.setImage({ width: 10, height: 20 }, `k${i}`);
  assert.equal(calls.getParameter - p0, 1, "one limit query");
  assert.equal(calls.getExtension - e0, 1, "one extension lookup");
  assert.deepEqual(calls.aniso, [8, 8, 8, 8]);
});

test("a lost context's answers (null) are not kept", () => {
  const f = fakeGl({ lost: true });
  const r = new ParallaxRenderer({}, f.gl);
  assert.equal(r.maxTextureSize, 0);
  r.setImage({ width: 10, height: 20 }, "a");
  assert.deepEqual(f.calls.aniso, [], "no anisotropy while lost");
  f.setLost(false);
  assert.equal(r.maxTextureSize, 16384, "asked again once the context answers");
  r.setImage({ width: 10, height: 20 }, "b");
  assert.deepEqual(f.calls.aniso, [8]);
});

console.log(`${passed} passed`);
