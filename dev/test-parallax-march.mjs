// 2026-12-02 (Map Parallax dedup): the ONE ray search (scripts/parallax/parallax-march.mjs: marchGlsl + its CPU twin
// firstSurface) and the ONE background program link (scripts/parallax/gl-warm.mjs), both in api.parallaxLib v2. Checks: the
// twin gives exactly what the three loops it replaced gave (the window / token GLSL, parallax-core marchRay, Map Parallax's
// marchHeight), the GLSL text is the common subset of ES 1.0 / 3.00 and refuses bad input, and warmProgram's statuses on a fake
// WebGL context. Pure Node. Run from the module folder: node dev/test-parallax-march.mjs
import assert from "node:assert/strict";
import { firstSurface, marchGlsl } from "../scripts/parallax/parallax-march.mjs";
import { warmProgram, warmReady } from "../scripts/parallax/gl-warm.mjs";
import { marchRay } from "../scripts/parallax/parallax-core.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// The loop as every copy had it before 2026-12-02 (ai-gen's window / token shaders and marchRay with top 1, bottom 0; Map
// Parallax's shader and marchHeight with its own range), verbatim in JS, with the one fix of 2026-12-02 (the last step is hMin
// exactly and a hit is a flag, not `hit >= 0`: the next test): the reference the shared function must equal.
function oldLoop(at, hMax, hMin, n, bisect) {
  let hPrev = hMax, hit = -1, hitTop = 0, found = false;
  for (let i = 0; i <= n; i++) {
    const hh = i >= n ? hMin : hMax - ((hMax - hMin) * i) / n;
    const hv = at(hh);
    if (hv >= hh) { hit = hh; hitTop = hv; found = true; break; }
    hPrev = hh;
  }
  let h = hMin;
  if (found && hit >= hMax) h = hMax;
  else if (found) {
    let lo = hit, hi = hPrev;
    for (let k = 0; k < bisect; k++) { const m = 0.5 * (lo + hi); if (at(m) >= m) lo = m; else hi = m; }
    h = 0.5 * (lo + hi);
  }
  return { h, hit, hitTop };
}

let seed = 12345;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);

await test("firstSurface = the old loops (+ the last-step fix) exactly (random height fields, ranges, step counts, bisections)", () => {
  for (let trial = 0; trial < 3000; trial++) {
    const N = 4 + Math.floor(rnd() * 60), prof = Array.from({ length: N }, () => rnd());
    const sample = (u) => { const f = Math.min(1, Math.max(0, u)) * (N - 1), i = Math.floor(f), t = f - i; return prof[i] * (1 - t) + prof[Math.min(N - 1, i + 1)] * t; };
    const hMin = rnd() * 0.5, hMax = hMin + rnd() * (1 - hMin), g = hMin + rnd() * (hMax - hMin);
    const u0 = rnd(), L = (rnd() - 0.5) * 0.8, n = 1 + Math.floor(rnd() * 64), bi = Math.floor(rnd() * 8);
    const at = (h) => sample(u0 - L * (h - g));
    const a = firstSurface(at, hMax, hMin, n, bi), b = oldLoop(at, hMax, hMin, n, bi);
    assert.equal(a.h, b.h, `trial ${trial}`);
    assert.equal(a.hit, b.hit);
    assert.equal(a.hitH, b.hitTop);
  }
});

await test("marchRay (the window's CPU reference) still answers as before through firstSurface", () => {
  const H = Array.from({ length: 64 }, (_, i) => (i > 20 && i < 40 ? 0.9 : 0.2));
  for (const [u, off, focus, steps] of [[0.5, 0.1, 0.45, 16], [0.2, -0.3, 0.5, 64], [0.9, 0.05, 0, 8], [0.33, 0, 0.45, 8]]) {
    const sample = (s) => { const n = H.length, f = Math.min(1, Math.max(0, s)) * (n - 1), i = Math.floor(f), t = f - i; return H[i] * (1 - t) + H[Math.min(n - 1, i + 1)] * t; };
    const at = (hh) => u - off * (hh - focus);
    const ref = oldLoop((hh) => sample(at(hh)), 1, 0, steps, 6);
    const r = marchRay(H, u, off, focus, steps);
    assert.equal(r.h, ref.h); assert.equal(r.s, at(ref.h));
  }
});

await test("marchGlsl: one function, constant bounds, no texture reads or version syntax of its own; the caller's names", () => {
  const s = marchGlsl({ name: "march", params: "vec2 L", at: (h) => `uvOf(-L * (${h} - uGround))`, maxSteps: 64, bisect: 6 });
  assert.match(s, /^float march\(vec2 L, float top, float bottom, float n, out float hit, out float hitH\)\{/);
  assert.match(s, /for \(int i = 0; i <= 64; i\+\+\)/);
  assert.match(s, /for \(int k = 0; k < 6; k\+\+\)/);
  assert.match(s, /float hv = H\(uvOf\(-L \* \(hh - uGround\)\)\);/);
  assert.match(s, /if \(H\(uvOf\(-L \* \(m - uGround\)\)\) >= m\) lo = m; else hi = m;/);
  assert.doesNotMatch(s, /#version|texture|uniform|precision|gl_Frag|\bin\s+vec|\bout\s+vec4/);
  assert.equal(marchGlsl({ at: (h) => `p(${h})`, height: "D", maxSteps: 8, bisect: 0 }).includes("float march(float top"), true, "no params");
  assert.match(marchGlsl({ at: (h) => `p(${h})`, height: "D", maxSteps: 8, bisect: 0 }), /float hv = D\(p\(hh\)\);[\s\S]*k < 0;/);
  assert.throws(() => marchGlsl({}), /at\(h\) is required/);
  assert.throws(() => marchGlsl({ at: String, name: "a b" }), /bad name/);
  assert.throws(() => marchGlsl({ at: String, maxSteps: 1.5 }), /maxSteps/);
  assert.throws(() => marchGlsl({ at: String, bisect: -1 }), /bisect/);
});

await test("a surface met only at the last step is a hit, whatever the rounding of top - range * n / n (bottom 0)", () => {
  // 2026-12-02, Map Parallax "circle at the viewport centre": the last step rounded a hair below a bottom of 0 (the GPU's
  // rounded 1 / n; here top 0.9: (0.9 * 13) / 13 > 0.9 in doubles) and `hit < 0` read the hit as "no hit" -> height 0 under
  // the floor. The last step is the bottom exactly and the hit is a flag: the floor is found for every step count.
  const floor = 9 / 255;
  for (const top of [0.9, 1]) for (let n = 1; n <= 64; n++) {
    const r = firstSurface(() => floor, top, 0, n, 6);
    assert.ok(r.hit >= 0, `top ${top}, n ${n}: a hit (${r.hit})`);
    assert.ok(Math.abs(r.h - floor) <= top / n / 2 ** 6, `top ${top}, n ${n}: h ${r.h} = the floor ${floor}`);
  }
  // the GLSL: the same last step and flag (the sign of the hit height decides nothing)
  const s = marchGlsl({ at: (h) => `p(${h})`, maxSteps: 64, bisect: 6 });
  assert.match(s, /float hh = fi >= n \? bottom : top - \(top - bottom\) \* fi \/ n;/);
  assert.match(s, /if \(!found\) return bottom;/);
  assert.doesNotMatch(s, /hit < 0\.0/);
});

// ---------------------------------------------------------------- warmProgram on a fake context
globalThis.requestAnimationFrame = (f) => setTimeout(f, 1);
globalThis.cancelAnimationFrame = (id) => clearTimeout(id);
let binds = 0, links = 0;
const binds2 = [];
globalThis.PIXI = { Shader: class { constructor(p) { this.p = p; } } };
const fakeRenderer = ({ ext = true, linkOk = true, framesToLink = 2, bindThrows = false } = {}) => {
  let polls = 0;
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2, LINK_STATUS: 3,
    getExtension: (n) => (ext && n === "KHR_parallel_shader_compile" ? { COMPLETION_STATUS_KHR: 99 } : null),
    createShader: () => ({}), shaderSource() {}, compileShader() {}, createProgram: () => ({}), attachShader() {}, linkProgram() {},
    getProgramParameter: (p, k) => (k === 99 ? ++polls > framesToLink : linkOk), getProgramInfoLog: () => "log", getShaderInfoLog: () => "slog",
    deleteProgram() {}, deleteShader() {},
    ACTIVE_ATTRIBUTES: 4, getActiveAttrib: (_p, i) => ({ name: ["aVertexPosition", "aColor", "gl_VertexID"][i] }), bindAttribLocation: (_p, i, n) => binds2.push([i, n])
  };
  const _link = gl.linkProgram; gl.linkProgram = () => { links++; polls = 0; _link(); };
  gl.getProgramParameter = ((f) => (p, k) => (k === 4 ? 3 : f(p, k)))(gl.getProgramParameter);
  const r = { gl, CONTEXT_UID: 7, shader: { bind: (s) => { if (bindThrows) throw new Error("compile"); binds++; s.p.glPrograms[7] = {}; }, reset() {} } };
  return r;
};
const prog = () => ({ vertexSrc: "v", fragmentSrc: "f", glPrograms: {} });

await test("warmProgram: ready / linked / noext / compiled / failed / gone; warmReady", async () => {
  const warn = console.warn; console.warn = () => {};
  try {
    const p0 = prog(); p0.glPrograms[7] = {};
    assert.equal(await warmProgram(fakeRenderer(), p0), "ready");
    assert.equal(await warmProgram({}, prog()), "ready", "no context: nothing to do");
    const b0 = binds, p1 = prog();
    assert.equal(await warmProgram(fakeRenderer(), p1, () => true), "linked");
    assert.equal(binds, b0 + 1, "PIXI's own compile ran once (a cache hit)");
    assert.equal(await warmProgram(fakeRenderer({ ext: false }), prog()), "noext", "Map Parallax: the first use compiles it");
    assert.equal(await warmProgram(fakeRenderer({ ext: false }), prog(), () => true, { noExt: "compile" }), "compiled", "thick tokens: now");
    assert.equal(await warmProgram(fakeRenderer({ linkOk: false }), prog()), "failed");
    assert.equal(await warmProgram(fakeRenderer({ bindThrows: true }), prog()), "failed");
    let alive = true; const p2 = warmProgram(fakeRenderer({ framesToLink: 50 }), prog(), () => alive); alive = false;
    assert.equal(await p2, "gone");
    for (const s of ["ready", "linked", "compiled"]) assert.equal(warmReady(s), true, s);
    for (const s of ["noext", "failed", "gone"]) assert.equal(warmReady(s), false, s);
  } finally { console.warn = warn; }
});

// 2026-12-03 (parallax perf): six token filters of one program loading together link ONE twin; a caller that joins a
// link whose callers have all gone starts a new one (no false "failed")
await test("warmProgram: one background link per program at a time; a dead link is restarted for a live caller", async () => {
  const r = fakeRenderer({ framesToLink: 4 });
  let made = 0; const cp = r.gl.createProgram; r.gl.createProgram = () => { made++; return cp(); };
  const p = prog();
  const st = await Promise.all(Array.from({ length: 6 }, () => warmProgram(r, p, () => true)));
  assert.equal(made, 1, "one twin");
  assert.ok(st.every((s) => s === "linked" || s === "ready"), st.join());
  const r2 = fakeRenderer({ framesToLink: 30 }), q = prog();
  made = 0; const cp2 = r2.gl.createProgram; r2.gl.createProgram = () => { made++; return cp2(); };
  let alive = true; const g = warmProgram(r2, q, () => alive); alive = false;
  const late = warmProgram(r2, q, () => true);
  assert.equal(await g, "gone");
  assert.equal(await late, "linked");
});

await test("warmProgram: a GLSL 1 twin is relinked with PIXI's attribute order (both of PIXI's links are cache hits); GLSL 3 links once", async () => {
  links = 0; binds2.length = 0;
  assert.equal(await warmProgram(fakeRenderer(), prog(), () => true), "linked");
  assert.equal(links, 2);
  assert.deepEqual(binds2, [[0, "aColor"], [1, "aVertexPosition"]], "sorted by name, gl_ built-ins skipped");
  links = 0; binds2.length = 0;
  const p3 = { vertexSrc: "#version 300 es\nvoid main(){}", fragmentSrc: "f", glPrograms: {} };
  assert.equal(await warmProgram(fakeRenderer(), p3, () => true), "linked");
  assert.equal(links, 1);
  assert.deepEqual(binds2, []);
});

console.log(`\n${passed} passed`);
