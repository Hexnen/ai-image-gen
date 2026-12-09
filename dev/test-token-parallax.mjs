// W6-O: depth parallax on canvas tokens, the pure parts (scripts/parallax/token-core.mjs): switches, unsupported
// tokens, look vectors (pointer / camera), the uv offset for any token transform, strength, depth texture size,
// half-float packing, the PIXI filter GLSL (mirrors the parallax window's ray search; alpha untouched), plus static
// checks of the wiring (settings, hooks, no token HUD buttons, lang en/pl, no own network / paid calls). Pure Node.
// Run from the module folder: node dev/test-token-parallax.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  tokenWanted, unsupportedReason, pointerLook, cameraLook, uvOffset, cleanStrength, depthFactor, floatToHalf, halfToFloat,
  toHalfArray, lookIsRest, TOKEN_VS, TOKEN_FS, STRENGTH_DEFAULT, gmOnList, gmOnListAfter, gmOnListAfterAll, gmOnToReapply,
  sceneFieldPlace, sceneOnShown, sceneNowKey
} from "../scripts/parallax/token-core.mjs";
import { offsetFor, MAX_SHIFT, marchRay } from "../scripts/parallax/parallax-core.mjs";
import { marchGlsl } from "../scripts/parallax/parallax-march.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/** PIXI-style matrix {a, b, c, d}: x' = a·x + c·y, y' = b·x + d·y */
const mat = (sx, sy, rot = 0) => ({ a: sx * Math.cos(rot), b: sx * Math.sin(rot), c: -sy * Math.sin(rot), d: sy * Math.cos(rot) });
const apply = (m, v) => ({ x: m.a * v.x + m.c * v.y, y: m.b * v.x + m.d * v.y });

await test("switches: world off wins, token override, scene default off", () => {
  assert.equal(tokenWanted({}), false, "scene off by default");
  assert.equal(tokenWanted({ scene: true }), true);
  assert.equal(tokenWanted({ scene: true, token: "off" }), false);
  assert.equal(tokenWanted({ scene: false, token: "on", gmOn: true }), true, "GM-confirmed on beats an off scene");
  assert.equal(tokenWanted({ world: false, scene: true, token: "on", gmOn: true }), false);
  assert.equal(tokenWanted({ scene: true, token: "junk" }), true, "unknown = inherit");
});

await test("W6-U F6: an owner's plain 'on' cannot beat an off scene; 'off' from anyone; the owner's current setup still on", () => {
  assert.equal(tokenWanted({ scene: false, token: "on" }), false, "plain on (owner setFlag / pre-W6-U) = like the scene");
  assert.equal(tokenWanted({ scene: false, token: "on", gmOn: false }), false);
  assert.equal(tokenWanted({ scene: true, token: "on" }), true, "scene 'Invincible' on + tokens 'on' (owner's setup) = shown");
  assert.equal(tokenWanted({ scene: true, token: "off", gmOn: true }), false, "off wins even over a GM list entry");
  assert.equal(tokenWanted({ scene: false, token: "", gmOn: true }), false, "a stale list entry without the token's 'on' = nothing");
  // tolerant reader of the scene's GM list
  assert.deepEqual(gmOnList(null), []);
  assert.deepEqual(gmOnList("abc"), []);
  assert.deepEqual(gmOnList(["a", "a", 3, "", null, "b", "x".repeat(65)]), ["a", "b"]);
  // GM writes
  assert.deepEqual(gmOnListAfter(["a"], "b", "on"), ["a", "b"]);
  assert.equal(gmOnListAfter(["a", "b"], "b", "on"), null, "already there: no write");
  assert.deepEqual(gmOnListAfter(["a", "b"], "b", ""), ["a"]);
  assert.deepEqual(gmOnListAfter(["a", "b"], "b", "off"), ["a"]);
  assert.equal(gmOnListAfter(["a"], "b", "off"), null);
  assert.equal(gmOnListAfter(["a"], "", "on"), null);
  // bughunt r3: a pasted batch is one write carrying every token
  assert.deepEqual(gmOnListAfterAll(["a"], [["b", "on"], ["c", "on"], ["d", "on"], ["a", "off"]]), ["b", "c", "d"]);
  assert.equal(gmOnListAfterAll(["a", "b"], [["a", "on"], ["b", "on"]]), null, "nothing to change: no write");
  assert.equal(gmOnListAfterAll(["a"], []), null);
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.match(src, /gmOn: gmOn\(token\.document\)/, "whyNot passes the GM confirmation");
  assert.match(src, /if \(!game\.user\?\.isGM \|\| !scene/, "only a GM writes the scene list");
  assert.match(src, /flagChanged\(changes\) && userId === game\.user\?\.id\) mirrorGmOn/, "only the user's OWN change is mirrored");
  assert.match(src, /flagChanged\(changes, FLAG_GM_ON\)/, "a list change re-checks the tokens");
});

await test("bughunt r4: GM-list writes of two GM clients reconcile; framed 404 reports the looked-up key", () => {
  const rec = (mode, at = 1000) => ({ mode, at });
  const modes = { t1: "on", t2: "on", t3: "", t4: "off" };
  const opts = { now: 2000, ttl: 10000, modeOf: (id) => modes[id] };
  // the other GM's later write dropped my t1: re-add it; t2 still there: nothing
  assert.deepEqual(gmOnToReapply(["t2"], [["t1", rec("on")], ["t2", rec("on")]], opts), [["t1", "on"]]);
  // my removal of t4 was undone by the other write: remove again
  assert.deepEqual(gmOnToReapply(["t4"], [["t4", rec("off")]], opts), [["t4", "off"]]);
  // token's mode changed since (another GM switched it): leave it; token gone: leave it; old memory: leave it
  assert.deepEqual(gmOnToReapply([], [["t3", rec("on")], ["gone", rec("on")]], opts), []);
  assert.deepEqual(gmOnToReapply([], [["t1", rec("on", -20000)]], opts), []);
  assert.deepEqual(gmOnToReapply("junk", null, opts), []);
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.match(src, /flagChanged\(changes, FLAG_GM_ON\)\) reconcileGmOn\(scene\)/, "a list change reconciles");
  assert.match(src, /reportMissing\(depthImage\(this\.frame, this\.src\)\)/, "framed: report the unframed key");
  assert.match(src, /depthIndex\.lookup\(depthImage\(fr, src\)\)/, "lookup key matches the reported key (one rule: token-frame-core depthImage)");
});

await test("unsupported tokens are skipped with a reason", () => {
  assert.equal(unsupportedReason({ src: "tokens/hero.webp" }), "");
  assert.equal(unsupportedReason({ src: "tokens/hero.webp", preview: true }), "preview");
  assert.equal(unsupportedReason({ src: "tokens/hero.webp", meshOk: false }), "mesh");
  assert.equal(unsupportedReason({ src: "tokens/hero.webm" }), "video");
  assert.equal(unsupportedReason({ src: "tokens/hero.MP4?x=1" }), "video");
  assert.equal(unsupportedReason({ src: "tokens/hero.webp", video: true }), "video");
  assert.equal(unsupportedReason({ src: "tokens/hero.webp", ring: true }), "ring");
  assert.equal(unsupportedReason({ src: "icons/svg/mystery-man.svg" }), "image");
  assert.equal(unsupportedReason({ src: "data:image/png;base64,AAA" }), "image");
  assert.equal(unsupportedReason({ src: "" }), "image");
});

await test("pointer look: towards the pointer, full at reach, fades to 0 far away", () => {
  const c = { x: 1000, y: 1000 }, size = 100;
  assert.deepEqual(pointerLook(c, c, size), { x: 0, y: 0 });
  const r = pointerLook({ x: 1000 + 62.5, y: 1000 }, c, size); // reach 1.25 × half size
  near(r.x, 1, 1e-9); near(r.y, 0);
  const up = pointerLook({ x: 1000, y: 1000 - 40 }, c, size);
  assert.ok(up.y < 0 && up.x === 0, "up = negative y (screen y down)");
  const diag = pointerLook({ x: 1100, y: 1100 }, c, size);
  assert.ok(Math.hypot(diag.x, diag.y) <= 1 + 1e-9, "unit disc");
  assert.deepEqual(pointerLook({ x: 1000 + 250, y: 1000 }, c, size), { x: 0, y: 0 }, "2.5 token sizes away: flat");
  near(Math.hypot(...Object.values(pointerLook({ x: 1000 + 100, y: 1000 }, c, size))), 1, 1e-9, "1 token size: still full");
  let prev = Infinity;
  for (let d = 70; d <= 300; d += 10) { // beyond the reach (62.5): only the fade acts
    const m = Math.hypot(...Object.values(pointerLook({ x: 1000 + d, y: 1000 }, c, size)));
    assert.ok(m <= prev + 1e-12, `fade monotonic at ${d}`);
    prev = m;
  }
  assert.deepEqual(pointerLook(null, c, size), { x: 0, y: 0 });
  assert.deepEqual(pointerLook(c, c, 0), { x: 0, y: 0 });
});

await test("camera look: screen centre flat, half short side = full, clamped", () => {
  assert.deepEqual(cameraLook({ x: 960, y: 540 }, 1920, 1080), { x: 0, y: 0 });
  const r = cameraLook({ x: 960 + 540, y: 540 }, 1920, 1080);
  near(r.x, 1); near(r.y, 0);
  const far = cameraLook({ x: 1920, y: 1080 }, 1920, 1080);
  near(Math.hypot(far.x, far.y), 1, 1e-9);
  assert.deepEqual(cameraLook({ x: 1, y: 1 }, 0, 0), { x: 0, y: 0 });
});

await test("uv offset: equals the window's offsetFor for an unrotated token at any zoom", () => {
  for (const [w, h] of [[400, 400], [512, 768]]) {
    for (const s of [0.25, 1, 3.7]) {
      const o = uvOffset({ x: 0.6, y: -0.3 }, 0.5, mat(s, s), w, h);
      const e = offsetFor({ x: 0.6, y: -0.3 }, 0.5, w * s, h * s);
      near(o.x, e.x, 1e-12, "x"); near(o.y, e.y, 1e-12, "y");
    }
  }
});

await test("uv offset: on screen the shift is always along the look, size = strength × MAX_SHIFT × short side (scale, mirror, rotation)", () => {
  const look = { x: 0.8, y: 0.3 };
  for (const m of [mat(2, 2), mat(-2, 2), mat(1.5, -0.75), mat(1, 1, Math.PI / 2), mat(0.8, 1.3, 0.7), mat(-1, 1, -2.1)]) {
    const W = 300, H = 200;
    const o = uvOffset(look, 0.5, m, W, H);
    const scr = apply(m, { x: o.x * W, y: o.y * H }); // uv -> local px -> screen
    const sw = Math.hypot(m.a, m.b) * W, sh = Math.hypot(m.c, m.d) * H;
    const px = 0.5 * MAX_SHIFT * Math.min(sw, sh);
    near(scr.x, look.x * px, 1e-9, "screen x"); near(scr.y, look.y * px, 1e-9, "screen y");
  }
  // mirror: the uv offset flips, the screen motion does not
  const a = uvOffset({ x: 1, y: 0 }, 0.5, mat(1, 1), 100, 100), b = uvOffset({ x: 1, y: 0 }, 0.5, mat(-1, 1), 100, 100);
  near(a.x, -b.x);
  // degenerate transform / no texture: no shift
  assert.deepEqual(uvOffset({ x: 1, y: 0 }, 0.5, { a: 0, b: 0, c: 0, d: 0 }, 100, 100), { x: 0, y: 0 });
  assert.deepEqual(uvOffset({ x: 1, y: 0 }, 0.5, mat(1, 1), 0, 100), { x: 0, y: 0 });
  // look clamped to the unit disc, strength to 0..1
  const big = uvOffset({ x: 5, y: 0 }, 3, mat(1, 1), 100, 100);
  near(big.x, MAX_SHIFT, 1e-12);
});

await test("strength setting and depth texture size", () => {
  assert.equal(cleanStrength(0.5), 0.5);
  assert.equal(cleanStrength("0.42"), 0.4);
  assert.equal(cleanStrength(0), 0.1);
  assert.equal(cleanStrength(9), 1);
  assert.equal(cleanStrength("x"), STRENGTH_DEFAULT);
  assert.equal(cleanStrength(null), STRENGTH_DEFAULT);
  assert.equal(depthFactor(512, 300), 1);
  assert.equal(depthFactor(1024, 1024), 2);
  assert.equal(depthFactor(941, 1672), 4);
  assert.ok(Math.max(941, 1672) / depthFactor(941, 1672) <= 512);
});

await test("half floats: exact on the 1/1024 grid, < 1/2048 relative error in 0..1, specials", () => {
  for (let i = 0; i <= 1024; i++) near(halfToFloat(floatToHalf(i / 1024)), i / 1024, 0, `grid ${i}`);
  let worst = 0;
  for (let i = 0; i < 20000; i++) {
    const v = Math.random();
    const r = halfToFloat(floatToHalf(v));
    if (v > 6.1e-5) worst = Math.max(worst, Math.abs(r - v) / v);
    else assert.ok(Math.abs(r - v) < 6e-8, "subnormal range");
  }
  assert.ok(worst <= 2 ** -11 + 1e-12, `worst ${worst}`);
  assert.equal(floatToHalf(0), 0);
  assert.equal(floatToHalf(-0), 0x8000);
  assert.equal(floatToHalf(1), 0x3c00);
  assert.equal(floatToHalf(65504), 0x7bff);
  assert.equal(floatToHalf(1e9), 0x7bff);
  assert.equal(floatToHalf(Infinity), 0x7c00);
  assert.ok(Number.isNaN(halfToFloat(floatToHalf(NaN))));
  near(halfToFloat(floatToHalf(1e-6)), 1e-6, 6e-8);
  const arr = toHalfArray(new Float32Array([0, 0.5, 1, 0.25]));
  assert.ok(arr instanceof Uint16Array && arr.length === 4);
  assert.deepEqual([...arr].map(halfToFloat), [0, 0.5, 1, 0.25]);
});

await test("rest: a zero look disables the filter (token renders exactly as without the module)", () => {
  assert.equal(lookIsRest({ x: 0, y: 0 }), true);
  assert.equal(lookIsRest({ x: 0.001, y: 0 }), true);
  assert.equal(lookIsRest({ x: 0.01, y: 0 }), false);
  assert.equal(lookIsRest(null), true);
});

await test("GLSL: legacy PIXI filter (SpriteMaskFilter vertex), GLSL ES 1.0, same ray search as the window", () => {
  assert.match(TOKEN_VS, /attribute vec2 aTextureCoord;/, "legacy filter attributes");
  assert.match(TOKEN_VS, /vTokUv = \(otherMatrix \* vec3\(aTextureCoord, 1\.0\)\)\.xy;/);
  assert.doesNotMatch(TOKEN_FS, /#version|texture\(|textureLod|out vec4/, "GLSL ES 1.0 only");
  for (const s of ["uSampler", "uDepth", "inputClamp", "uTokToIn", "uOff", "uDTexel", "uFocus", "uGamma", "uContrast", "uHoleFill", "uSteps"]) {
    assert.match(TOKEN_FS, new RegExp(`uniform \\w+ ${s};`), s);
  }
  const gl = read("scripts/parallax/parallax-gl.mjs");
  // the pieces that must stay identical to the window's shader
  for (const piece of [
    "float cond(float d){ float g = pow(clamp(d, 0.0, 1.0), uGamma); return clamp((g - 0.5) * uContrast + 0.5, 0.0, 1.0); }",
    "float hole = smoothstep(1.6, 3.5, stretch) * uHoleFill;",
    "for (int k = 0; k < 12; k++) { p += dir * stepL; if (H(p) <= target) break; }"
  ]) {
    assert.ok(gl.includes(piece), `window shader has: ${piece}`);
    assert.ok(TOKEN_FS.includes(piece), `token shader has: ${piece}`);
  }
  // the ray's sample point: the window's, but with this pixel's shift (hover split 2026-12-02: camera on the rim band)
  assert.ok(gl.includes("vec2 at(vec2 uv, float h){ return uv - uOff * (h - uFocus); }"), "window: one shift");
  assert.ok(TOKEN_FS.includes("vec2 at(vec2 uv, float h){ return uv - gOff * (h - uFocus); }"), "token: the pixel's shift");
  // 2026-12-02: the ray search itself is ONE function (parallax-march.mjs marchGlsl), the same text in both shaders
  const march = marchGlsl({ params: "vec2 uv", at: (h) => `at(uv, ${h})`, maxSteps: 64, bisect: 6 });
  assert.equal(TOKEN_FS.split(march).length, 2, "the token shader carries the shared march once");
  assert.match(gl, /const MARCH = marchGlsl\(\{ params: "vec2 uv", at: \(h\) => `at\(uv, \$\{h\}\)`, maxSteps: 64, bisect: 6 \}\);/, "the window builds the same one");
  assert.match(TOKEN_FS, /float h = march\(uv, 1\.0, 0\.0, max\(uSteps, 1\.0\), hit, hitH\);/);
  assert.match(gl, /float h = march\(uv, 1\.0, 0\.0, float\(uSteps\), hit, hitH\);/);
  assert.match(TOKEN_FS, /for \(int i = 0; i <= 64; i\+\+\)/, "same max steps as the window (64)");
});

await test("GLSL: the output alpha is the input alpha (silhouette, borders, hit areas untouched); a cut-out (uWhole) only: its object's own", () => {
  assert.match(TOKEN_FS, /vec4 orig = texture2D\(uSampler, vTextureCoord\);/);
  // 2026-12-09: a clear pixel returns at once unless the token is a cut-out and a shifted point of its object can reach it
  assert.match(TOKEN_FS, /if \(\(orig\.a <= 0\.0 && \(uWhole < 0\.5 \|\| clearAround\(uv\)\)\) \|\| uv\.x < 0\.0 \|\| uv\.y < 0\.0 \|\| uv\.x > 1\.0 \|\| uv\.y > 1\.0\) \{ gl_FragColor = orig; return; \}/);
  const outs = TOKEN_FS.match(/gl_FragColor = [^;]+;/g);
  assert.deepEqual(outs, ["gl_FragColor = orig;", "gl_FragColor = vec4(rgb * a, a);"]);
  assert.match(TOKEN_FS, /float a = uWhole > 0\.5 \? \(c\.a > 0\.004 \? c\.a : 0\.0\) : orig\.a;/);
  assert.match(TOKEN_FS, /vec3 rgb = c\.a > 0\.004 \? c\.rgb \/ c\.a : orig\.a > 0\.004 \? orig\.rgb \/ orig\.a : vec3\(0\.0\);/, "never a division by a zero alpha");
  // displaced reads go through the clamped input sampler only; W6-U: outside the (screen-cut) input = the fallback
  assert.match(TOKEN_FS, /texture2D\(uSampler, clamp\(q, inputClamp\.xy, inputClamp\.zw\)\)/);
  assert.match(TOKEN_FS, /q\.x < inputClamp\.x - hp\.x \|\| q\.y < inputClamp\.y - hp\.y \|\| q\.x > inputClamp\.z \+ hp\.x \|\| q\.y > inputClamp\.w \+ hp\.y\) return fb;/);
  assert.match(TOKEN_FS, /vec4 c = inpOr\(s, orig\);/, "shifted colour falls back to the unshifted pixel");
  assert.doesNotMatch(TOKEN_FS, /\binp\(/, "no unguarded displaced read left");
  assert.equal((TOKEN_FS.match(/texture2D\(uSampler,/g) ?? []).length, 2, "orig + the guarded read (clearAround reads through inpOr too)");
});

await test("ray search on a token-sized profile: zero offset returns the pixel itself (filter at rest = identity)", () => {
  const Hm = Array.from({ length: 64 }, (_, i) => (i > 20 && i < 40 ? 0.9 : 0.2));
  for (const u of [0.1, 0.33, 0.5, 0.9]) near(marchRay(Hm, u, 0, 0.45, 8).s, u, 1e-12);
});

await test("wiring: settings, hooks, cleanup, no token HUD buttons, api", () => {
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.match(read("scripts/settings.mjs"), /registerTokenSettings\(\)/);
  assert.match(read("scripts/sheet-button.mjs"), /registerTokenParallax\(\)/);
  assert.match(read("scripts/parallax/entry.mjs"), /tokens: tokenApi/);
  for (const h of ["canvasReady", "canvasTearDown", "drawToken", "destroyToken", "refreshToken", "updateToken", "updateScene", "renderSceneConfig", "renderTokenConfig", "canvasPan"]) {
    assert.ok(src.includes(`Hooks.on("${h}"`), h);
  }
  assert.match(src, /canvasTearDown", \(\) => \{ detachAll\(\{ dropDepth: true \}\)/, "scene change destroys the depth textures");
  assert.match(src, /type: PIXI\.TYPES\.HALF_FLOAT/);
  assert.match(src, /scope: "world", config: true, restricted: true,\s+type: new foundry\.data\.fields\.BooleanField\(\{ initial: true \}\)/);
  assert.match(src, /initial: "pointer"/);
  assert.match(src, /prefers-reduced-motion: reduce/);
  assert.match(src, /createFrameGuard/);
  // 2026-12-06 (owner): no generate-image / depth / upscale buttons in the token HUD (the tile HUD keeps its upscale button)
  for (const f of ["scripts/parallax/token-parallax.mjs", "scripts/sheet-button.mjs", "scripts/upscale/upscale-entry.mjs"]) {
    assert.ok(!read(f).includes("renderTokenHUD"), `${f}: no token HUD button`);
  }
  assert.match(read("scripts/upscale/upscale-entry.mjs"), /Hooks\.on\("renderTileHUD", tileHudButton\)/, "tile HUD upscale button stays");
  for (const banned of ["executeGeneration", "fetch(", "XMLHttpRequest", "api.openai", "googleapis", "openrouter"]) {
    assert.ok(!src.includes(banned) && !read("scripts/parallax/token-core.mjs").includes(banned), `no ${banned}`);
  }
  assert.ok(!/forEach\(.*generate|for \(const t of .*\) .*DepthApp/.test(src), "no mass generation");
});

await test("bugfix: refreshToken never rebuilds a failed map (only a new image or a switch-off acts)", () => {
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  const hook = src.slice(src.indexOf('Hooks.on("refreshToken"'), src.indexOf('Hooks.on("updateToken"'));
  const iErr = hook.indexOf('if (v.status === "error") {');
  const iMesh = hook.indexOf("token.mesh !== v.mesh");
  assert.ok(iErr > 0 && iErr < iMesh, "the error guard runs before the mesh check");
  assert.match(hook, /if \(v\.status === "error"\) \{ if \(token\.document\?\.texture\?\.src !== v\.src \|\| whyNot\(token\)\) attach\(token\)\.catch\(\(\) => \{\}\); return; \}/);
});

await test("lang: every AIIMG.TokenParallax.* key used exists in en and pl", () => {
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  const used = new Set(src.match(/AIIMG\.TokenParallax\.[A-Za-z.]+[A-Za-z]/g));
  used.delete("AIIMG.TokenParallax.Token"); // the template `AIIMG.TokenParallax.Token.${k}`
  for (const k of ["Inherit", "On", "Off"]) used.add(`AIIMG.TokenParallax.Token.${k}`);
  used.delete("AIIMG.TokenParallax.Lean"); // 2026-12-09 lean fields: L(k) = `AIIMG.TokenParallax.Lean.${k}`
  for (const k of ["Label", "Hint", "Auto", "Map", "Own", "HeightLabel", "HeightHint"]) used.add(`AIIMG.TokenParallax.Lean.${k}`);
  used.delete("AIIMG.TokenParallax.Scene"); // the helper L(k) = `AIIMG.TokenParallax.Scene.${k}`
  for (const k of ["Label", "Hint", "Legend", "Intro", "Tab", "Now.Unsaved", ...["World", "Slow", "Reduced", "On", "Off", "OnElsewhere", "OffElsewhere"].map((x) => `Now.${x}`)]) {
    used.add(`AIIMG.TokenParallax.Scene.${k}`);
  }
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of used) assert.ok(typeof j[k] === "string" && j[k].length > 0, `${lang}: ${k}`);
  }
  assert.ok(used.size >= 17, `keys ${used.size}`);
});

await test("scene config: place, live preview value, now line", () => {
  assert.equal(sceneFieldPlace({ hostTab: true, ownTab: true }), "host");
  assert.equal(sceneFieldPlace({ hostTab: true }), "host");
  assert.equal(sceneFieldPlace({ ownTab: true }), "own");
  assert.equal(sceneFieldPlace({}), "basics");
  assert.equal(sceneOnShown(true, null, "s1"), true);
  assert.equal(sceneOnShown(undefined, null, "s1"), false);
  assert.equal(sceneOnShown(true, { id: "s1", on: false }, "s1"), false, "the unsaved box wins on its own scene");
  assert.equal(sceneOnShown(false, { id: "s1", on: true }, "s1"), true);
  assert.equal(sceneOnShown(false, { id: "s1", on: true }, "s2"), false, "other scenes keep their saved value");
  assert.equal(sceneOnShown(true, { id: "s1", on: false }, undefined), true);
  assert.equal(sceneNowKey({ world: false, slow: true, on: true }), "World");
  assert.equal(sceneNowKey({ slow: true, reducedMotion: true, on: true }), "Slow");
  assert.equal(sceneNowKey({ reducedMotion: true, on: true }), "Reduced");
  assert.equal(sceneNowKey({ on: true }), "On");
  assert.equal(sceneNowKey({ on: false }), "Off");
  assert.equal(sceneNowKey({ on: true, onCanvas: false }), "OnElsewhere");
  assert.equal(sceneNowKey({ on: false, onCanvas: false }), "OffElsewhere");
});

await test("scene config wiring: own tab only without map-parallax, preview cleared on close, field out of Basics", () => {
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.match(src, /if \(game\.modules\?\.get\?\.\(HOST_MODULE\)\?\.active\) return;/, "no own tab when map-parallax hosts the field");
  assert.match(src, /const HOST_MODULE = "moinens-map-parallax";\s+const HOST_TAB = "mmpx";/);
  assert.match(src, /SC\.PARTS\[SCENE_TAB\] = \{ template: `modules\/\$\{MODULE_ID\}\/templates\/scene-tab\.hbs`/);
  assert.match(src, /if \(footer\) SC\.PARTS\.footer = footer;/, "footer stays the last part");
  assert.match(src, /Hooks\.on\("closeSceneConfig", \(app\) => forms\.setScenePreview\(app\?\.document, null\)\)/);   // C7: forms = token-parallax-config.mjs
  assert.match(src, /return sceneOnShown\(scene\?\.getFlag\?\.\(MODULE_ID, FLAG\), forms\.preview\(\), scene\?\.id\);/);
  assert.match(src, /return \{ preview: \(\) => scenePreview,/);
  assert.match(src, /input\.name = `flags\.\$\{MODULE_ID\}\.\$\{FLAG\}`;/, "saved by the window's own Save");
  const tpl = read("templates/scene-tab.hbs");
  assert.match(tpl, /class="tab scrollable[^"]*\{\{#if tab\.active\}\} active\{\{\/if\}\}" data-group="\{\{tab\.group\}\}" data-tab="\{\{tab\.id\}\}"/);
  // the preview never writes: no update / setFlag / setting / socket in the preview path
  const prev = src.slice(src.indexOf("function setScenePreview"), src.indexOf("function sceneConfigField"));
  assert.ok(prev.length > 50 && !/update\(|setFlag|settings\.set|socket/.test(prev), "preview writes nothing");
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
