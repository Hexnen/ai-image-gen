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

// 2026-12-03 (parallax perf): createAsync links in the background: no status query until the driver reports completion
await (async () => {
  const name = "createAsync: link polled with COMPLETION_STATUS_KHR only, then the same renderer (statuses + uniforms once)";
  try {
    const q = [];
    let polls = 0;
    const ext = { COMPLETION_STATUS_KHR: "DONE" };
    const gl = new Proxy({ MAX_TEXTURE_SIZE: "MTS", TEXTURE_2D: "T2D", LINK_STATUS: "LINK", COMPILE_STATUS: "COMP" }, { get: (t, k) => {
      if (k in t) return t[k];
      if (k === "isContextLost") return () => false;
      if (k === "getExtension") return (n) => (n === "KHR_parallel_shader_compile" ? ext : null);
      if (k === "getProgramParameter") return (_p, w) => { q.push(w); return w === "DONE" ? ++polls >= 3 : true; };
      if (k === "getShaderParameter") return (_s, w) => { q.push(w); return true; };
      if (k === "getUniformLocation") return () => { q.push("uniform"); return {}; };
      if (typeof k === "symbol") return undefined;
      return () => ({});
    } });
    const canvas = { getContext: () => gl };
    const r = await ParallaxRenderer.createAsync(canvas);
    assert.ok(r instanceof ParallaxRenderer);
    assert.deepEqual(q.slice(0, 3), ["DONE", "DONE", "DONE"], "only completion polls first");
    assert.equal(q[3], "LINK");
    assert.ok(q.includes("uniform") && q.indexOf("uniform") > 3);
    assert.ok(r.u && Object.keys(r.u).length > 0);
    assert.deepEqual(r.shaders, [], "shader objects freed after the link");
    q.length = 0; polls = 0;
    assert.equal(await ParallaxRenderer.createAsync(canvas, {}, () => false), null, "caller gone: null");
    assert.ok(!q.includes("LINK"), "no status query for a dropped renderer");
    assert.equal(await ParallaxRenderer.createAsync({ getContext: () => null }), null, "no WebGL2: null");
    passed++; console.log(`ok   ${name}`);
  } catch (e) { console.error(`FAIL ${name}
`, e); process.exitCode = 1; }
})();

// 2026-12-03 (async restore / open): a stale program (lost AND restored between two polls) ends the wait; a renderer of an
// earlier context does not lose the context again (a newer renderer lives on it), one of its own context does
await (async () => {
  const name = "linkDone stops on a program of a dead context (null status); destroy loses only its own context";
  try {
    const { linkDone } = await import("../scripts/parallax/gl-warm.mjs");
    let st = false, polls = 0;
    const gl = { isContextLost: () => false, getExtension: (n) => (n === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: "DONE" } : null),
      getProgramParameter: () => { polls++; return polls >= 2 ? st : false; } };
    st = null;
    assert.equal(await linkDone(gl, {}), false, "stale program: false");
    assert.equal(polls, 2, "stopped at the null answer");
    polls = 0; st = true;
    assert.equal(await linkDone(gl, {}), true);
    const mk = ({ lost = false, stale = false } = {}) => {
      const calls = { lose: 0 };
      const g = new Proxy({ DELETE_STATUS: "DEL" }, { get: (t, k) => {
        if (k in t) return t[k];
        if (k === "isContextLost") return () => lost;
        if (k === "getProgramParameter") return (_p, w) => (w === "DEL" && stale ? null : true);
        if (k === "getShaderParameter") return () => true;
        if (k === "getExtension") return (n) => (n === "WEBGL_lose_context" ? { loseContext: () => { calls.lose++; } } : null);
        if (typeof k === "symbol") return undefined;
        return () => ({});
      } });
      return { g, calls };
    };
    for (const [o, want] of [[{}, 1], [{ stale: true }, 0], [{ lost: true }, 0]]) {
      const { g, calls } = mk(o);
      new ParallaxRenderer({}, g).destroy();
      assert.equal(calls.lose, want, JSON.stringify(o));
    }
    passed++; console.log(`ok   ${name}`);
  } catch (e) { console.error(`FAIL ${name}
`, e); process.exitCode = 1; }
})();

console.log(`${passed} passed`);
