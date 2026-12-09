// Tokenizer frame over the token parallax: the pure rules (scripts/parallax/token-frame-core.mjs: Tokenizer's layout,
// frame choice, flag), the shader branches (token-core TOKEN_FS), and applyTargets (history.mjs) on a fake Foundry with
// a fake Tokenizer API. No network, no keys, no images (the live check is replaced). Pure Node.
// Run from the module folder: node dev/test-token-frame.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  tokenizerLayout, frameLayout, mapUv, imageRect, tokenizerKind, pickerDataPath, tokenizerFrame, targetFolderOf,
  frameFlagKey, makeFrameFlag, frameFor, frameSig, layoutError, layoutOk, FRAME_FLAG, depthImage, tokenDepthImage,
  tokenizerSettings, folderOf, ownFramePlan, ownFrameSize, frameParts, clearFrame, pixelsKey, OWN_FRAME_MAX_PX
} from "../scripts/parallax/token-frame-core.mjs";
import { TOKEN_FS, TOKEN_FS_FRAMED } from "../scripts/parallax/token-core.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/**
 * Tokenizer 5.0.3's own steps, transcribed literally (Layer.fromImage drawImage args, View.addImageLayer translate +
 * scale, Layer.redraw drawImage at position with source·scale, View.redraw onto the token): image px (x, y) -> token px.
 */
function tokenizerReplica({ iw, ih, size, offset, crop }, x, y) {
  const height = Math.max(1000, size, ih, iw), width = Math.max(1000, size, ih, iw);
  const direction = crop ? ih > iw : ih < iw;
  const scaledWidth = !direction ? height * (iw / ih) : width;
  const scaledHeight = direction ? width * (ih / iw) : height;
  const yOffset = (width - scaledWidth) / 2, xOffset = (height - scaledHeight) / 2;
  // drawImage(img, 0, 0, nw, nh, yOffset, xOffset, scaledWidth, scaledHeight): dx = yOffset, dy = xOffset
  const sx = yOffset + (x / iw) * scaledWidth, sy = xOffset + (y / ih) * scaledHeight;
  const layer = { position: { x: 0, y: 0 }, scale: 1, w: width };
  const position = { x: offset, y: offset };
  if (position.x && position.y) {
    const upX = width * (position.x / size), upY = height * (position.y / size);
    layer.position.x -= upX; layer.position.y -= upY;
    layer.scale *= (width - Math.abs(upX) * 2) / width;
  }
  const lx = layer.position.x + sx * layer.scale, ly = layer.position.y + sy * layer.scale;
  return { x: (lx / width) * size, y: (ly / height) * size };
}

test("layout = Tokenizer's own placement (square, portrait, landscape, small, crop, offsets)", () => {
  const cases = [
    { iw: 1024, ih: 1024, size: 400, offset: -35, crop: false },
    { iw: 832, ih: 1216, size: 400, offset: -35, crop: false },
    { iw: 1536, ih: 1024, size: 400, offset: -35, crop: false },
    { iw: 512, ih: 512, size: 400, offset: -35, crop: false },
    { iw: 832, ih: 1216, size: 400, offset: -35, crop: true },
    { iw: 1024, ih: 1024, size: 600, offset: 0, crop: false },
    { iw: 1024, ih: 1024, size: 400, offset: 20, crop: false },
    { iw: 2048, ih: 1024, size: 256, offset: -65, crop: true }
  ];
  for (const c of cases) {
    const m = tokenizerLayout(c);
    assert.ok(m, JSON.stringify(c));
    for (const [x, y] of [[0, 0], [c.iw, c.ih], [c.iw * 0.3, c.ih * 0.8], [c.iw / 2, c.ih / 2]]) {
      const t = tokenizerReplica(c, x, y);
      const back = mapUv(m, t.x / c.size, t.y / c.size);
      near(back.x, x / c.iw, 1e-9, `${JSON.stringify(c)} x`);
      near(back.y, y / c.ih, 1e-9, `${JSON.stringify(c)} y`);
    }
  }
});

test("layout: default offset shrinks the picture by 2·35/400 around the centre; no offset = fills the token", () => {
  const m = tokenizerLayout({ iw: 1024, ih: 1024 });
  near(mapUv(m, 0.5, 0.5).x, 0.5); near(mapUv(m, 0.5, 0.5).y, 0.5);
  near(mapUv(m, 35 / 400, 35 / 400).x, 0, 1e-12);
  near(mapUv(m, 365 / 400, 0.5).x, 1, 1e-12);
  const id = tokenizerLayout({ iw: 1024, ih: 1024, offset: 0 });
  assert.deepEqual([id.ax, id.bx, id.ay, id.by], [1, -0, 1, -0]);
  const r = imageRect(m, 400);
  near(r.x, 35); near(r.w, 330);
  assert.equal(tokenizerLayout({ iw: 0, ih: 10 }), null);
  assert.equal(tokenizerLayout({ iw: 10, ih: 10, size: 400, offset: -200 }), null, "offset that leaves nothing");
  const f = frameLayout({ fw: 512, fh: 512 });
  assert.deepEqual([f.ax, f.bx, f.ay, f.by], [1, -0, 1, -0], "a square frame covers the token");
});

test("Tokenizer's actor kind, frame choice and Data paths", () => {
  assert.equal(tokenizerKind({ type: "character" }), "pc");
  assert.equal(tokenizerKind({ type: "character", system: { subtype: { type: "npc" } } }), "npc");
  assert.equal(tokenizerKind({ type: "superhero" }), "npc");
  assert.equal(pickerDataPath("[data] modules/vtta-tokenizer/img/default-frame-pc.png"), "modules/vtta-tokenizer/img/default-frame-pc.png");
  assert.equal(pickerDataPath("[s3:bucket] x/y.png"), "");
  assert.equal(pickerDataPath("[forgevtt] x/y.png"), "");
  assert.equal(pickerDataPath("/frames/a.png/"), "frames/a.png");
  const S = {
    "add-frame-default": true, "frame-tint": false, "default-frame-pc": "[data] f/pc.png", "default-frame-npc": "[data] f/npc.png",
    "default-frame-neutral": "[data] f/neutral.png", "default-frame-tint": "[data] f/tint.png"
  };
  const get = (k) => S[k];
  assert.equal(tokenizerFrame(get, { kind: "pc" }), "f/pc.png");
  assert.equal(tokenizerFrame(get, { kind: "npc", disposition: -1 }), "f/npc.png");
  assert.equal(tokenizerFrame(get, { kind: "npc", disposition: 0 }), "f/neutral.png");
  assert.equal(tokenizerFrame(get, { kind: "npc", disposition: "1" }), "f/neutral.png");
  assert.equal(tokenizerFrame(get, { kind: "npc", disposition: -2 }), "f/npc.png", "secret = hostile frame (Tokenizer's default branch)");
  S["frame-tint"] = true;
  assert.equal(tokenizerFrame(get, { kind: "pc" }), "f/tint.png");
  assert.equal(tokenizerFrame(get, { kind: "npc", disposition: 1 }), "f/tint.png");
  S["add-frame-default"] = false;
  assert.equal(tokenizerFrame(get, { kind: "pc" }), "", "frames off");
  assert.equal(targetFolderOf("ai-image-gen/invincible/a b.webp"), "[data] ai-image-gen/invincible");
  assert.equal(targetFolderOf("hero.webp"), "");
  assert.equal(targetFolderOf("https://x.y/a/b.png"), "");
});

test("flag: where it lives, only while the token shows the framed file, damaged / future flags ignored", () => {
  assert.equal(frameFlagKey("prototypeToken.texture.src", "m"), `prototypeToken.flags.m.${FRAME_FLAG}`);
  assert.equal(frameFlagKey("texture.src", "m"), `flags.m.${FRAME_FLAG}`);
  assert.equal(frameFlagKey("img", "m"), null, "portraits never carry it");
  const map = tokenizerLayout({ iw: 1024, ih: 1024 }), fmap = frameLayout({ fw: 400, fh: 400 });
  const flag = makeFrameFlag({ src: "ai/x.Token.abc.webp", image: "ai/x.webp", frame: "f/npc.png", map, fmap });
  const fr = frameFor(flag, "/ai/x.Token.abc.webp?123");
  assert.ok(fr, "same file (route, query)");
  assert.equal(fr.image, "ai/x.webp");
  assert.equal(fr.frame, "f/npc.png");
  assert.equal(frameFor(flag, "ai/other.webp"), null, "stale after an undo / another image");
  assert.equal(frameFor({ ...flag, v: 2 }, flag.src), null);
  assert.equal(frameFor({ ...flag, map: { ...map, ax: NaN } }, flag.src), null);
  assert.equal(frameFor(null, flag.src), null);
  assert.equal(frameFor({ ...flag, fmap: null }, flag.src).frame, "", "no frame layout = no overlay, the depth still maps");
  const noFrame = makeFrameFlag({ src: "a", image: "b", map });
  assert.equal(noFrame.frame, ""); assert.equal(noFrame.fmap, null);
  assert.equal(JSON.parse(JSON.stringify(flag)).map.ax, map.ax, "plain JSON (flag storage)");
  assert.notEqual(frameSig(fr), frameSig(frameFor({ ...flag, image: "ai/y.webp" }, flag.src)));
  assert.equal(frameSig(null), "");
});

test("depth picture: a framed token's map is the unframed picture's, everywhere it is looked up (Allen the Alien, 2026-12-06)", () => {
  // Allen's prototype token as stored in the world: the framed file + the flag naming the unframed picture
  const framed = "ai-image-gen/invincible/actor-superhero/allen_the_alien.Token.mx6kqpnv.webp";
  const image = "ai-image-gen/invincible/actor-superhero/allen-the-alien-token-mx6kqpnkz2i.webp";
  const flag = { v: 1, src: framed, image, frame: "modules/vtta-tokenizer/img/default-frame-npc.png",
    map: { ax: 1.2121212121212122, bx: -0.10606060606060606, ay: 1.2121212121212122, by: -0.10606060606060606 }, fmap: { ax: 1, bx: 0, ay: 1, by: 0 } };
  const proto = { texture: { src: framed }, flags: { "moinens-ai-gen": { [FRAME_FLAG]: flag } } };
  assert.equal(tokenDepthImage(proto, "moinens-ai-gen"), image);
  assert.equal(depthImage(frameFor(flag, framed), framed), image);
  // the token shows another file now (flag stale), no flag, damaged flag, nothing at all: the token's own file
  assert.equal(tokenDepthImage({ ...proto, texture: { src: "a/other.webp" } }, "moinens-ai-gen"), "a/other.webp");
  assert.equal(tokenDepthImage({ texture: { src: "a/plain.webp" } }, "moinens-ai-gen"), "a/plain.webp");
  assert.equal(tokenDepthImage({ texture: { src: framed }, flags: { "moinens-ai-gen": { [FRAME_FLAG]: { v: 9 } } } }, "moinens-ai-gen"), framed);
  assert.equal(tokenDepthImage(null, "moinens-ai-gen"), "");
  // one rule: the canvas filter and the readiness board's "Parallax" column (status, plan, run, open) both use it
  const tp = read("scripts/parallax/token-parallax.mjs"), cols = read("scripts/readiness/aigen-columns.mjs");
  assert.match(tp, /depthIndex\.lookup\(depthImage\(fr, src\)\)/);
  assert.match(tp, /depthIndex\.reportMissing\(depthImage\(this\.frame, this\.src\)\)/);
  assert.doesNotMatch(tp, /fr \? fr\.image : src|this\.frame \? this\.frame\.image/, "no second copy of the rule");
  assert.match(cols, /const tokenDepthSrc = \(a\) => tokenDepthImage\(a\?\.prototypeToken, MODULE_ID\);/);
  assert.match(cols, /const pathOf = \(a\) => \(ofToken \? tokenDepthSrc\(a\) : a\.img\);/);
  assert.doesNotMatch(cols.slice(cols.indexOf("function depthColumn")), /tokenSrc\(/, "the parallax column never looks up the framed file");
});

test("live check: matching file passes, shifted / other picture fails, frame pixels skipped", () => {
  const n = 32, N = n * n;
  const mk = (f) => { const a = new Uint8ClampedArray(N * 4); for (let i = 0; i < N; i++) { const c = f(i % n, Math.floor(i / n)); a.set([c, 255 - c, (c * 3) & 255, 255], i * 4); } return a; };
  const ref = mk((x, y) => (x * 7 + y * 3) & 255);
  const same = mk((x, y) => (x * 7 + y * 3) & 255);
  const shifted = mk((x, y) => ((x + 3) * 7 + y * 3) & 255);
  assert.ok(layoutOk(layoutError(same, ref, null, n)));
  assert.ok(!layoutOk(layoutError(shifted, ref, null, n)));
  // frame ring covering a different colour is skipped
  const framed = mk((x, y) => (x < 4 ? 0 : (x * 7 + y * 3) & 255));
  const fa = new Uint8Array(N); for (let i = 0; i < N; i++) fa[i] = i % n < 4 ? 255 : 0;
  assert.ok(!layoutOk(layoutError(framed, ref, null, n)) || layoutError(framed, ref, null, n).error > 0);
  near(layoutError(framed, ref, fa, n).error, 0);
  const empty = new Uint8ClampedArray(N * 4);
  assert.ok(!layoutOk(layoutError(empty, ref, null, n)), "nothing opaque = no evidence = fail");
});

test("GLSL: a separate FRAMED program; the plain one is the pre-frame shader; alpha stays the input's", () => {
  assert.match(TOKEN_FS_FRAMED, /^precision highp float;\n#define FRAMED\n/);
  assert.equal(TOKEN_FS_FRAMED.replace("#define FRAMED\n", ""), TOKEN_FS, "same source, one define");
  for (const u of ["uHasFrame", "uInner", "uFrame", "uImgMap", "uFrMap"]) assert.match(TOKEN_FS, new RegExp(`#ifdef FRAMED[\\s\\S]*uniform \\w+ ${u};[\\s\\S]*#else`), u);
  assert.match(TOKEN_FS, /#else\nvec2 dUv\(vec2 p\)\{ return p; \}\n#endif/, "plain = the token uv as before");
  assert.match(TOKEN_FS, /float H\(vec2 p\)\{ return cond\(texture2D\(uDepth, dUv\(p\)\)\.r\); \}/);
  assert.equal((TOKEN_FS.match(/texture2D\(uDepth, (?!dUv)/g) ?? []).length, 0, "every depth read goes through the layout");
  assert.match(TOKEN_FS, /#ifdef FRAMED\n  c = underFrame\(s, c\);\n#endif/);
  assert.match(TOKEN_FS, /if \(uHasFrame > 0\.5\) \{ float fa0 = frameA\(uv\); if \(fa0 > 0\.002\) \{ vec4 pin = innerAt\(uv\); float ta = texture2D\(uTok, uv\)\.a; float pw = clamp\(ta - fa0, 0\.0, 1\.0\) \/ max\(ta, 0\.004\); rgb = pin\.a > 0\.004 \? clamp\(orig\.rgb \/ a \+ pw \* \(rgb - pin\.rgb \/ pin\.a\), 0\.0, 1\.0\) : orig\.rgb \/ a; \} \}/, "frame·fa + moved picture·(1 - fa) inside the mask (ta = 1); none past the picture or the mask");
  assert.match(read("scripts/parallax/token-parallax.mjs"), /if \(u\.uHasFrame\) u\.uTok = mesh\.texture;/, "the framed file's own alpha");
  const i = TOKEN_FS.indexOf("if (uHasFrame > 0.5) { float fa0"), o = TOKEN_FS.indexOf("gl_FragColor = vec4(rgb * a, a);"), l = TOKEN_FS.indexOf("rgb = clamp(rgb, 0.0, 1.0);");
  assert.ok(l < i && i < o, "the frame goes over the light / dust, right before the output");
  assert.equal((TOKEN_FS.match(/texture2D\(uSampler,/g) ?? []).length, 2, "no extra read of the input");
  // the plain program, with the FRAMED blocks stripped, has no frame code left
  const pre = (src, framed) => {
    const out = [];
    let keep = true, inBlock = false;
    for (const line of src.split("\n")) {
      if (line === "#ifdef FRAMED") { assert.ok(!inBlock, "no nesting"); inBlock = true; keep = framed; continue; }
      if (line === "#else" && inBlock) { keep = !framed; continue; }
      if (line === "#endif" && inBlock) { inBlock = false; keep = true; continue; }
      if (keep) out.push(line);
    }
    assert.ok(!inBlock, "every block closed");
    return out.join("\n");
  };
  const plain = pre(TOKEN_FS, false), framedSrc = pre(TOKEN_FS, true);
  assert.doesNotMatch(plain, /uInner|uFrame|uImgMap|underFrame|frameA|uHasFrame/);
  assert.match(framedSrc, /c = underFrame\(s, c\);/);
  const src = ["token-parallax", "token-flags", "token-depth", "token-parallax-config"].map((f) => read(`scripts/parallax/${f}.mjs`)).join("\n") /* C7 split */;
  assert.match(src, /super\(TOKEN_VS, framed \? TOKEN_FS_FRAMED : TOKEN_FS, \{/, "program per kind");
  assert.match(src, /new \(filterClass\(\)\)\(d\.tex, d\.w, d\.h, !!fr\)/);
  assert.match(src, /const info = await depthIndex\.lookup\(depthImage\(fr, src\)\);/, "the map of the unframed picture (token-frame-core depthImage)");
  assert.match(src, /v\.frameSig !== frameSig\(fr\)/, "a new frame record rebuilds the view");
  assert.match(src, /flagChanged\(changes, FRAME_FLAG\)/);
});

// ---------- the framed token drawn by ai-gen (2026-12-06: Tokenizer's was soft and washed out) ----------
/** A w×w frame like Tokenizer's default: transparent corners, a solid brown ring with a soft outer edge and a coloured
 *  inner edge, a grey "glass" (alpha falling toward the centre) over the opening. */
function ringFrame(w = 64) {
  const px = new Uint8ClampedArray(w * w * 4);
  const c = (w - 1) / 2;
  for (let y = 0; y < w; y++) for (let x = 0; x < w; x++) {
    const r = Math.hypot(x - c, y - c) / w, o = (y * w + x) * 4;
    if (r > 0.49) continue;                                          // outside
    if (r > 0.47) px.set([140, 60, 20, 120], o);                     // soft outer edge
    else if (r > 0.40) px.set([140, 60, 20, 255], o);                // solid ring
    else if (r > 0.39) px.set([120, 50, 15, 200], o);                // coloured antialiased inner edge (kept)
    else px.set([200, 200, 200, Math.round(130 * r / 0.39)], o);     // grey glass
  }
  return px;
}
const at = (px, w, x, y) => Array.from(px.slice((y * w + x) * 4, (y * w + x) * 4 + 4));

test("frameParts: the grey glass over the opening goes, the ring and its coloured inner edge stay; clip = opening + ring", () => {
  const w = 64, px = ringFrame(w);
  const p = frameParts(px, w, w);
  const i = (x, y) => y * w + x;
  assert.ok(p.count > 0);
  assert.equal(p.glass[i(32, 32)], 1, "faint glass at the centre");
  assert.equal(p.glass[i(40, 32)], 1, "grey glass");
  assert.equal(p.glass[i(32, 4)], 0, "solid ring");
  assert.equal(p.clip[i(32, 32)], 1); assert.equal(p.clip[i(32, 4)], 1, "ring");
  assert.equal(p.clip[i(32, 1)], 0, "soft OUTER edge: no picture / colour layer under it (no light seam)");
  assert.equal(p.clip[i(0, 0)], 0, "corner");
  // the coloured inner edge pixel (r 0.39..0.40) stays in the frame
  const edge = [...Array(w * w).keys()].find((k) => { const r = Math.hypot(k % w - 31.5, Math.floor(k / w) - 31.5) / w; return r > 0.392 && r < 0.398; });
  assert.equal(p.glass[edge], 0, "coloured antialiasing of the ring is not glass");
  const c = clearFrame(px, p);
  assert.equal(at(c.frame, w, 40, 32)[3], 0, "glass cleared");
  assert.deepEqual(at(c.frame, w, 32, 4), at(px, w, 32, 4), "ring untouched");
  assert.equal(at(px, w, 40, 32)[3] > 0, true, "the input is not changed");
  assert.deepEqual(at(c.mask, w, 32, 32), [255, 255, 255, 255]);
  assert.deepEqual(at(c.mask, w, 0, 0), [0, 0, 0, 0]);
});

test("frameParts: an open ring (gap to the border) or a solid centre has no glass; clip = the silhouette", () => {
  const w = 64, px = ringFrame(w);
  for (let y = 0; y < 33; y++) for (let x = 30; x < 34; x++) px[(y * w + x) * 4 + 3] = Math.min(px[(y * w + x) * 4 + 3], 100);
  const p = frameParts(px, w, w);
  assert.equal(p.count, 0);
  assert.equal(p.glass.some(Boolean), false);
  assert.equal(p.clip[32 * w + 32], 1, "inside the silhouette");
  const solid = ringFrame(w); solid.fill(255);
  const q = frameParts(solid, w, w);
  assert.equal(q.count, 0);
  assert.equal(q.clip.every((v) => v === 1), true);
});

test("ownFramePlan: only Tokenizer's plain setup (frame, no mask / texture / tint); colour layer as Tokenizer's", () => {
  const base = { "add-frame-default": true, "default-frame-npc": "[data] modules/vtta-tokenizer/img/default-frame-npc.png", "default-frame-neutral": "[data] f/neutral.png" };
  const plan = (o, who = { kind: "npc", disposition: -1 }) => ownFramePlan((k) => ({ ...base, ...o })[k], who);
  assert.deepEqual(plan({}), { size: 400, offset: -35, crop: false, frame: "modules/vtta-tokenizer/img/default-frame-npc.png", color: "white" });
  assert.equal(plan({}, { kind: "npc", disposition: 1 }).frame, "f/neutral.png");
  assert.equal(plan({ "default-color-layer": false }).color, "");
  assert.equal(plan({ "default-color": "#123456", "token-size": 512, "default-token-offset": 0, "default-crop-image": true }).color, "#123456");
  assert.deepEqual(tokenizerSettings((k) => ({ "token-size": 512, "default-token-offset": 0 })[k]), { size: 512, offset: 0, crop: false });
  for (const k of ["add-mask-default", "enable-default-texture-layer", "frame-tint"]) assert.equal(plan({ [k]: true }), null, `${k}: Tokenizer's own run`);
  assert.equal(plan({ "add-frame-default": false }), null, "no frame: nothing to draw");
  assert.equal(plan({ "default-frame-npc": "[s3] bucket/f.png" }), null, "a frame outside Data");
});

test("ownFrameSize: the picture at 1:1, at least Tokenizer's size, at most OWN_FRAME_MAX_PX", () => {
  const m = tokenizerLayout({ iw: 941, ih: 941 });             // offset -35 / 400: the picture spans 0.825 of the side
  assert.equal(ownFrameSize(m, 941, 941), OWN_FRAME_MAX_PX);   // 941 / 0.825 = 1141 -> capped
  near(ownFrameSize(m, 600, 600), Math.round(600 / 0.825), 0);
  assert.equal(ownFrameSize(m, 200, 200), 400, "never smaller than Tokenizer's own token");
  const r = imageRect(m, ownFrameSize(m, 600, 600));
  near(r.w, 600, 0.6, "1:1");
  const tall = tokenizerLayout({ iw: 500, ih: 1000 });
  assert.equal(ownFrameSize(tall, 500, 1000), OWN_FRAME_MAX_PX, "the long side counts");
  assert.equal(ownFrameSize(null, 0, 0), 400);
});

test("folderOf / pixelsKey", () => {
  assert.equal(folderOf("ai-image-gen/x/y.webp?v=2"), "ai-image-gen/x");
  assert.equal(folderOf("y.webp"), "");
  assert.equal(folderOf("https://h/a/b.webp"), "");
  assert.equal(targetFolderOf("ai-image-gen/x/y.webp"), "[data] ai-image-gen/x");
  const a = ringFrame(16), b = ringFrame(16); b[100] ^= 1;
  assert.equal(pixelsKey(a), pixelsKey(ringFrame(16)));
  assert.notEqual(pixelsKey(a), pixelsKey(b));
});

// ---------- applyTargets on a fake Foundry + fake Tokenizer ----------
const setProp = (obj, path, v) => { const ks = path.split("."); let o = obj; for (const k of ks.slice(0, -1)) o = o[k] ??= {}; o[ks.at(-1)] = v; };
const getProp = (obj, path) => path.split(".").reduce((o, k) => o?.[k], obj);
const toasts = [];
globalThis.ui = { notifications: { warn: (m) => toasts.push(m), info() {}, error() {}, notify() {}, remove() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
globalThis.foundry = { utils: { escapeHTML: String, getRoute: (p) => `/${p}` }, applications: { apps: { FilePicker: { implementation: null } } } };
const settings = new Map([["moinens-ai-gen.tokenizerFrame", true]]);
let canUpload = true;
const autoCalls = [];
let autoImpl = async (actor, o) => { autoCalls.push({ actor, o }); return `${o.targetFolder.replace("[data] ", "")}/hero.Token${o.nameSuffix}.webp`; };
const tokenizer = { id: "vtta-tokenizer", active: true, api: { autoToken: (...a) => autoImpl(...a) } };
globalThis.game = {
  user: { id: "gm", isGM: true, can: (p) => (p === "FILES_UPLOAD" ? canUpload : true) },
  i18n: { has: () => false, localize: (k) => k, format: (k) => k },
  modules: new Map([["vtta-tokenizer", tokenizer]]),
  system: { id: "invincible" },
  settings: { get: (ns, k) => settings.get(`${ns}.${k}`), set: async (ns, k, v) => { settings.set(`${ns}.${k}`, structuredClone(v)); return v; } }
};
const docs = new Map();
function mkDoc(uuid, documentName, data) {
  const d = {
    uuid, documentName, name: data.name ?? uuid, _source: structuredClone(data), updates: [],
    getFlag(scope, key) { return getProp(this._source.flags?.[scope] ?? {}, key); },
    async update(p) { this.updates.push(p); for (const [k, v] of Object.entries(p)) setProp(this._source, k, structuredClone(v)); return this; }
  };
  docs.set(uuid, d);
  return d;
}
globalThis.fromUuid = async (u) => docs.get(u) ?? null;
const { tokenFrameTest, typeFrameOn, setTypeFrame, frameWanted } = await import("../scripts/parallax/token-frame.mjs");
const H = await import("../scripts/history.mjs");
const MAP = tokenizerLayout({ iw: 1024, ih: 1024 });
tokenFrameTest.measure = async (actor, image, framed) => ({ flag: makeFrameFlag({ src: framed, image, frame: "f/npc.png", map: MAP, fmap: MAP }), check: { error: 0, share: 1 } });

const IMG = "ai-image-gen/invincible/hero.webp";
const setup = (type = "npc") => {
  docs.clear(); autoCalls.length = 0; toasts.length = 0;
  const actor = mkDoc("Actor.a", "Actor", { name: "Hero", img: "old.webp", prototypeToken: { texture: { src: "oldtok.webp" }, disposition: -1 } });
  actor.type = type;
  const tok = mkDoc("Scene.s.Token.t", "Token", { name: "Hero", texture: { src: "oldtok.webp" } });
  tok.actor = actor;
  return { actor, tok };
};
const targets = [
  { uuid: "Actor.a", field: "img", slot: "portrait" },
  { uuid: "Actor.a", field: "prototypeToken.texture.src", slot: "token" },
  { uuid: "Scene.s.Token.t", field: "texture.src", slot: "token" }
];

test("apply: token targets get Tokenizer's framed file + flag, the portrait the plain image; one Tokenizer run", async () => {
  const { actor, tok } = setup();
  const applied = await H.applyTargets(targets, IMG, { source: "fast" });
  assert.equal(autoCalls.length, 1);
  const o = autoCalls[0].o;
  assert.equal(autoCalls[0].actor, actor);
  assert.equal(o.tokenFilename, IMG);
  assert.equal(o.updateActor, false, "Tokenizer does not write the actor itself (ai-gen keeps the history)");
  assert.equal(o.isWildCard, false);
  assert.equal(o.targetFolder, "[data] ai-image-gen/invincible");
  assert.match(o.nameSuffix, /^\.[a-z0-9]+$/, "a new file per apply (history keeps the old ones)");
  const framed = applied[1].path;
  assert.match(framed, /hero\.Token\.[a-z0-9]+\.webp$/);
  assert.equal(actor._source.img, IMG);
  assert.equal(actor._source.prototypeToken.texture.src, framed);
  assert.equal(tok._source.texture.src, framed);
  assert.equal(applied[2].path, framed);
  const pf = actor._source.prototypeToken.flags["moinens-ai-gen"][FRAME_FLAG];
  assert.ok(frameFor(pf, framed), "prototype flag valid for its texture");
  assert.equal(pf.image, IMG);
  assert.ok(frameFor(tok._source.flags["moinens-ai-gen"][FRAME_FLAG], framed), "placed token flag");
  assert.equal(actor._source.flags?.["moinens-ai-gen"]?.[FRAME_FLAG], undefined, "no flag on the actor itself");
  // AIG-7: history is stored keyed (historyById); read it the way the module does
  assert.equal(H.historyOf({ flags: actor._source.flags }, "token")[0].next, framed, "undo knows the framed file");
  assert.equal(actor.updates.length, 2, "one update per target (texture + flag + history together)");
});

test("apply: portrait-only runs never call Tokenizer", async () => {
  setup();
  await H.applyTargets([targets[0]], IMG);
  assert.equal(autoCalls.length, 0);
});

// 2026-12-09 (6 vehicle tokens got an NPC portrait frame): the frame is a choice per actor type and per run
test("apply: a vehicle / challenge token is NOT framed by default (plain picture, alpha kept), an npc / superhero is", async () => {
  for (const type of ["vehicle", "challenge"]) {
    const { actor, tok } = setup(type);
    const applied = await H.applyTargets(targets, IMG, { source: "batch" });
    assert.equal(autoCalls.length, 0, `${type}: Tokenizer not run`);
    assert.equal(actor._source.prototypeToken.texture.src, IMG, `${type}: the clean (transparent) picture itself`);
    assert.equal(tok._source.texture.src, IMG);
    assert.equal(actor._source.prototypeToken.flags?.["moinens-ai-gen"]?.[FRAME_FLAG], undefined, "no frame flag");
    assert.deepEqual(applied.map((a) => a.path), [IMG, IMG, IMG]);
  }
  for (const type of ["npc", "superhero", "minions"]) {
    setup(type);
    await H.applyTargets(targets, IMG);
    assert.equal(autoCalls.length, 1, `${type}: framed as before`);
  }
});

test("apply: the run's choice wins (tokenFrame false on an npc = plain; true on a vehicle = framed)", async () => {
  let { actor } = setup("npc");
  await H.applyTargets(targets, IMG, { source: "fast", tokenFrame: false });
  assert.equal(autoCalls.length, 0);
  assert.equal(actor._source.prototypeToken.texture.src, IMG);
  ({ actor } = setup("vehicle"));
  await H.applyTargets(targets, IMG, { source: "fast", tokenFrame: true });
  assert.equal(autoCalls.length, 1);
  assert.match(actor._source.prototypeToken.texture.src, /hero\.Token\./);
  assert.deepEqual(H.frameOf({ tokenFrame: false }), { tokenFrame: false });
  assert.deepEqual(H.frameOf({ tokenFrame: "yes" }), {}, "only a boolean is a choice");
  assert.deepEqual(H.frameOf(undefined), {});
  assert.equal(frameWanted({ type: "" }, undefined), true, "an actor without a type: framed, as before");
});

test("per type: the GM's choice (world setting) over the kind's default; the default is stored as no choice", async () => {
  const K = "moinens-ai-gen.tokenFrameTypes";
  settings.delete(K);
  assert.equal(typeFrameOn("invincible.Actor.vehicle"), false);
  assert.equal(typeFrameOn("invincible.Actor.vehicle.token"), false, "a token key counts as its actor type");
  assert.equal(typeFrameOn("invincible.Actor.npc"), true);
  assert.equal(typeFrameOn("dnd5e.Actor.character"), true);
  assert.equal(typeFrameOn("somesystem.Actor.gizmo"), false, "unknown type: no frame");
  await setTypeFrame("invincible.Actor.vehicle.token", true);
  assert.deepEqual(settings.get(K), { "invincible|Actor|vehicle": true });
  await setTypeFrame("invincible.Actor.npc", false);
  assert.equal(typeFrameOn("invincible.Actor.npc"), false);
  setup("vehicle");
  await H.applyTargets(targets, IMG);
  assert.equal(autoCalls.length, 1, "vehicle framed: the GM said so");
  setup("npc");
  await H.applyTargets(targets, IMG);
  assert.equal(autoCalls.length, 0, "npc not framed: the GM said so");
  await setTypeFrame("invincible.Actor.vehicle", false);
  await setTypeFrame("invincible.Actor.npc", true);
  assert.deepEqual(settings.get(K), {}, "back to the defaults: nothing stored");
  settings.delete(K);
});

test("apply: setting off / no Tokenizer / inactive / no upload right = plain image, no flag, no call", async () => {
  for (const off of [
    () => settings.set("moinens-ai-gen.tokenizerFrame", false),
    () => game.modules.delete("vtta-tokenizer"),
    () => { tokenizer.active = false; },
    () => { canUpload = false; }
  ]) {
    const { actor } = setup();
    off();
    await H.applyTargets(targets, IMG);
    assert.equal(autoCalls.length, 0);
    assert.equal(actor._source.prototypeToken.texture.src, IMG);
    assert.equal(actor._source.prototypeToken.flags, undefined);
    settings.set("moinens-ai-gen.tokenizerFrame", true); game.modules.set("vtta-tokenizer", tokenizer); tokenizer.active = true; canUpload = true;
  }
});

test("apply: Tokenizer error or a layout mismatch = plain image, one warning per page", async () => {
  let { actor } = setup();
  const keep = autoImpl;
  autoImpl = async () => { throw new Error("upload refused"); };
  await H.applyTargets(targets, IMG);
  assert.equal(actor._source.prototypeToken.texture.src, IMG);
  assert.deepEqual(toasts, ["AIIMG.TokenFrame.Failed"]);
  autoImpl = keep;
  ({ actor } = setup());
  const m = tokenFrameTest.measure;
  tokenFrameTest.measure = async () => ({ flag: null, check: { error: 0.4, share: 0.5 } });
  await H.applyTargets(targets, IMG);
  assert.equal(actor._source.prototypeToken.texture.src, IMG, "a file that does not line up is not used");
  assert.equal(toasts.length, 0, "warned once per page already");
  tokenFrameTest.measure = m;
});

test("apply: Tokenizer's plain setup is drawn by ai-gen (no autoToken); the flag names the cleared frame", async () => {
  const { actor, tok } = setup();
  const keys = { "vtta-tokenizer.add-frame-default": true, "vtta-tokenizer.default-frame-npc": "[data] modules/vtta-tokenizer/img/default-frame-npc.png" };
  for (const [k, v] of Object.entries(keys)) settings.set(k, v);
  const calls = [];
  tokenFrameTest.own = async (a, image, plan) => {
    calls.push({ a, image, plan });
    const path = "ai-image-gen/invincible/hero-token-framed-x.webp";
    return { path, flag: makeFrameFlag({ src: path, image, frame: "ai-image-gen/_frames/default-frame-npc-k-clear.png", map: MAP, fmap: MAP }) };
  };
  try {
    await H.applyTargets(targets, IMG);
    assert.equal(autoCalls.length, 0, "Tokenizer's autoToken is not run");
    assert.equal(calls.length, 1, "one drawing for the prototype and the placed token");
    assert.equal(calls[0].a, actor);
    assert.equal(calls[0].plan.frame, "modules/vtta-tokenizer/img/default-frame-npc.png");
    assert.equal(actor._source.prototypeToken.texture.src, "ai-image-gen/invincible/hero-token-framed-x.webp");
    const f = frameFor(tok._source.flags["moinens-ai-gen"][FRAME_FLAG], tok._source.texture.src);
    assert.equal(f.image, IMG);
    assert.match(f.frame, /_frames\/.*-clear\.png$/);
    settings.set("vtta-tokenizer.add-mask-default", true);
    ({ } = setup());
    await H.applyTargets(targets, IMG);
    assert.equal(autoCalls.length, 1, "a mask layer: Tokenizer's own run as before");
  } finally {
    tokenFrameTest.own = null;
    for (const k of [...Object.keys(keys), "vtta-tokenizer.add-mask-default"]) settings.delete(k);
  }
});

test("lang: the new keys exist in en and pl", () => {
  const keys = new Set([...read("scripts/parallax/token-frame.mjs").matchAll(/"(AIIMG\.TokenFrame\.[A-Za-z.]+)"/g)].map((m) => m[1]));
  assert.ok(keys.size >= 4);
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of keys) assert.ok(typeof j[k] === "string" && j[k].length > 10, `${lang}: ${k}`);
  }
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}
console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
