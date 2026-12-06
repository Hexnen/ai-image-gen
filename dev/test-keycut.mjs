// 2026-11-30 character pipeline, phase 3: generation on a key colour + chroma cut (scripts/keycut/keycut-core.mjs, the
// vendored Talking Heads chroma.mjs). Synthetic pictures: a clean cut, key spill on the outline, a figure wearing the key
// colour, a picture on another key than asked, no key background, an uneven background, native alpha. Plus the method
// chain and fallback rules, the key choice, the prompt addition and the pipeline plan with a keyed picture.
// No Foundry, no network. Run from the module folder: node dev/test-keycut.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const K = await import("../scripts/keycut/keycut-core.mjs");
const P = await import("../scripts/pipeline/pipeline-core.mjs");

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };

// ------------------------------------------------------------------ synthetic pictures
const W = 240, H = 360;
const mix = (a, b, f) => [0, 1, 2].map((c) => Math.round(a[c] * (1 - f) + b[c] * f));
/**
 * A bust: head (skin) + hair (brown) + shoulders (shirt) on `bg`. Anti-aliased outline (the edge pixel mixed with the
 * background by coverage). opts.spill = px of the figure's outer ring tinted toward `bg`; opts.garment = a colour painted
 * as a shaded patch on the chest; opts.bgAt(x, y) = background colour per pixel.
 */
function bust(bg, { spill = 0, spillF = 0.55, garment = null, bgAt = null, alpha = false } = {}) {
  const px = new Uint8ClampedArray(W * H * 4);
  const skin = [222, 180, 150], hair = [80, 50, 30], shirt = [150, 40, 40];
  // signed distance (px, negative inside) to the figure: head circle + shoulders (a wide rounded box at the bottom)
  const sd = (x, y) => {
    const head = Math.hypot(x - W / 2, y - 120) - 62;
    const bx = Math.max(Math.abs(x - W / 2) - 80, 0), by = Math.max(250 - y, 0);
    const body = Math.hypot(bx, by) - 18;
    return Math.min(head, body);
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const b = bgAt ? bgAt(x, y) : bg;
    const d = sd(x + 0.5, y + 0.5);
    let c = y < 95 && Math.hypot(x - W / 2, y - 120) < 64 ? hair : y > 215 ? shirt : skin;
    if (garment && y > 270 && Math.abs(x - W / 2) < 50) c = mix(garment, [0, 0, 0], ((x - W / 2 + 50) / 100) * 0.45);
    if (spill && d > -spill && d <= 0) c = mix(c, bg, spillF);
    const cov = Math.min(1, Math.max(0, 0.5 - d));   // coverage of a 1 px edge
    if (alpha) {
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = Math.round(cov * 255);
    } else {
      const o = mix(b, c, cov);
      px[i] = o[0]; px[i + 1] = o[1]; px[i + 2] = o[2]; px[i + 3] = 255;
    }
  }
  return px;
}
const CYAN = [0, 255, 255], MAGENTA = [255, 0, 255], GREEN = [0, 255, 0];
// the model's key is never exact: a little noise on the background
const noisy = (base, amp = 6) => (x, y) => { const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453; const r = (s - Math.floor(s) - 0.5) * 2 * amp; return base.map((v) => Math.max(0, Math.min(255, Math.round(v + r)))); };

t("vendored chroma.mjs is Talking Heads' file (when TH sits next to this module)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const th = path.resolve(here, "../../moinens-talking-heads/scripts/expr/chroma.mjs");
  const mine = fs.readFileSync(path.resolve(here, "../scripts/keycut/chroma.mjs"), "utf8");
  if (!fs.existsSync(th)) { console.log("  (Talking Heads not installed next to ai-gen: copy check skipped)"); return; }
  const body = mine.split("\n").slice(4).join("\n");
  assert.equal(body.replace(/\r\n/g, "\n"), fs.readFileSync(th, "utf8").replace(/\r\n/g, "\n"), "re-copy chroma.mjs from Talking Heads");
});

t("clean cut on cyan: used, figure opaque, background transparent", () => {
  const r = K.keyCutout(bust(CYAN, { bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(r.ok, true, JSON.stringify(r.m)); assert.equal(r.key, "cyan"); assert.equal(r.reason, "");
  assert.equal(r.rgba[(10 * W + 10) * 4 + 3], 0, "corner transparent");
  assert.equal(r.rgba[(120 * W + W / 2) * 4 + 3], 255, "face opaque");
  assert.equal(r.rgba[(330 * W + W / 2) * 4 + 3], 255, "shirt opaque");
  assert.deepEqual(K.judgeFirstCut(r), { use: true, fallback: false, reason: "", avoidKey: null });
});

t("a half-key halo all around the outline (deeper than the despill band) -> ToonOut (soft)", () => {
  const r = K.keyCutout(bust(CYAN, { spill: 6, bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(r.ok, false); assert.equal(r.reason, "soft", JSON.stringify(r.m));
  const j = K.judgeFirstCut(r);
  assert.equal(j.fallback, true); assert.equal(j.avoidKey, null, "a halo is not a key on the figure");
});

// D12 (2026-11-30): pale-key pockets / slivers are repaired locally; wide opaque tint is not local -> ToonOut
const paint = (px, fn) => { for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = fn(x, y); if (c) { const i = (y * W + x) * 4; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; } } return px; };
const tintAt = (rgba, x, y) => { const i = (y * W + x) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], M = (r + g + b) / 3; return ((r - M) * -170 + (g - M) * 85 + (b - M) * 85) / (170 * 170 + 2 * 85 * 85); };

t("pale-key pocket enclosed by the figure + a sliver at the edge -> repaired locally, used, figure kept", () => {
  // a 5×5 pale-cyan pocket inside the face (glow over the key) and a 2×12 sliver on the cheek's edge (sizes like D12's
  // at 1024×1536: the patch cap is a share of the figure)
  const px = paint(bust(CYAN, { bgAt: noisy(CYAN) }), (x, y) =>
    (x >= 118 && x < 123 && y >= 118 && y < 123) ? [165, 230, 238] : (x >= 60 && x < 62 && y >= 112 && y < 124) ? [130, 200, 190] : null);
  const bare = K.keyCutout(px, W, H, { key: "cyan", repair: false });
  assert.equal(bare.ok, false); assert.equal(bare.reason, "spill", JSON.stringify(bare.m));
  const r = K.keyCutout(px, W, H, { key: "cyan" });
  assert.equal(r.ok, true, JSON.stringify(r.m)); assert.equal(r.repaired, true); assert.ok(r.fixed >= 45 && r.fixed < 200, String(r.fixed));
  assert.ok(r.m.spill0 > K.KEYCUT_QA.SPILL_MAX && r.m.spill === 0, JSON.stringify(r.m));
  assert.ok(tintAt(r.rgba, 120, 120) < 0.02, "pocket: no key tint left");
  const a = r.rgba[(120 * W + 120) * 4 + 3];
  assert.ok(a > 120 && a < 230, `pocket: soft glow alpha (${a})`);
  assert.equal(r.rgba[(140 * W + W / 2) * 4 + 3], 255, "face around the pocket untouched");
  assert.equal(r.rgba[(330 * W + W / 2) * 4 + 3], 255, "shirt untouched");
  assert.deepEqual(K.judgeFirstCut(r), { use: true, fallback: false, reason: "", avoidKey: null });
});

t("opaque key tint along the whole outline -> not local, nothing repaired, spill -> ToonOut", () => {
  // the figure's outer 6 px painted opaque pale cyan (rim light from the key everywhere)
  const sd = (x, y) => Math.min(Math.hypot(x - W / 2, y - 120) - 62, Math.hypot(Math.max(Math.abs(x - W / 2) - 80, 0), Math.max(250 - y, 0)) - 18);
  const px = paint(bust(CYAN, { bgAt: noisy(CYAN) }), (x, y) => { const d = sd(x + 0.5, y + 0.5); return d > -6 && d <= -1 ? [150, 225, 230] : null; });
  const r = K.keyCutout(px, W, H, { key: "cyan" });
  assert.equal(r.ok, false); assert.equal(r.reason, "spill", JSON.stringify(r.m)); assert.equal(r.fixed, 0);
});

t("a navy / violet costume next to the key is not tint (hue test): clean pass, nothing changed there", () => {
  const r = K.keyCutout(bust(CYAN, { garment: [30, 50, 150], bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(r.ok, true, JSON.stringify(r.m)); assert.equal(r.repaired, false);
  assert.equal(r.rgba[(300 * W + W / 2) * 4 + 3], 255);
  const v = K.keyCutout(bust(CYAN, { garment: [130, 80, 170], bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(v.ok, true, JSON.stringify(v.m));
});

t("figure wearing the key colour -> keyOnFigure, ToonOut, the key avoided next time", () => {
  const r = K.keyCutout(bust(CYAN, { garment: [0, 230, 230], bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(r.ok, false); assert.equal(r.reason, "keyOnFigure", JSON.stringify(r.m));
  const j = K.judgeFirstCut(r);
  assert.deepEqual(j, { use: false, fallback: true, reason: "keyOnFigure", avoidKey: "cyan" });
  assert.deepEqual(K.avoidList([], j.avoidKey), ["cyan"]);
  assert.equal(K.pickKeyColour({ avoid: K.avoidList([], j.avoidKey) }), "magenta");
});

t("a figure in a colour near another key is fine on cyan", () => {
  const r = K.keyCutout(bust(CYAN, { garment: [30, 200, 40], bgAt: noisy(CYAN) }), W, H, { key: "cyan" });
  assert.equal(r.ok, true, JSON.stringify(r.m));
});

t("wrong key: asked cyan, the model painted magenta -> found and cut on magenta", () => {
  const r = K.keyCutout(bust(MAGENTA, { bgAt: noisy(MAGENTA) }), W, H, { key: "cyan" });
  assert.equal(r.key, "magenta"); assert.equal(r.ok, true, JSON.stringify(r.m));
  const g = K.keyCutout(bust(GREEN, { bgAt: noisy(GREEN) }), W, H, { key: "cyan", tryOthers: false });
  assert.equal(g.ok, false); assert.equal(g.reason, "noKey"); assert.equal(g.rgba, undefined);
});

t("no key background (an ordinary picture) -> noKey (null from chroma), ToonOut", () => {
  const r = K.keyCutout(bust([120, 110, 100], { bgAt: noisy([120, 110, 100], 30) }), W, H, { key: "cyan" });
  assert.deepEqual([r.ok, r.reason, r.key], [false, "noKey", null]);
  assert.equal(K.judgeFirstCut(r).fallback, true);
});

t("uneven background (dark vignette in the top corners) -> unevenBg", () => {
  const vign = (x, y) => { const d = Math.min(Math.hypot(x, y), Math.hypot(W - x, y)); return d < 70 ? [0, 30, 30] : noisy(CYAN)(x, y); };
  const r = K.keyCutout(bust(CYAN, { bgAt: vign }), W, H, { key: "cyan" });
  assert.equal(r.ok, false); assert.equal(r.reason, "unevenBg", JSON.stringify(r.m));
});

t("an empty / full picture fails the share checks", () => {
  const blank = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) { blank[i * 4 + 1] = 255; blank[i * 4 + 2] = 255; blank[i * 4 + 3] = 255; }
  const r = K.keyCutout(blank, W, H, { key: "cyan" });
  assert.equal(r.ok, false); assert.ok(["empty", "noKey"].includes(r.reason), r.reason);
  const solid = new Uint8ClampedArray(W * H * 4).fill(255);
  assert.equal(K.chromaQuality(solid, W, H).reason, "noTransparency");
});

t("native alpha: a transparent picture is used as it is; an opaque one is not", () => {
  const a = K.alphaCut(bust(CYAN, { alpha: true }), W, H);
  assert.equal(a.ok, true); assert.ok(a.m.clear > 0.2);
  const o = K.alphaCut(bust(CYAN), W, H);
  assert.deepEqual([o.ok, o.reason], [false, "noAlpha"]);
});

t("native alpha over a painted background (D12 C road) -> paintedBg, also with a really transparent patch", () => {
  // alpha ~200 everywhere over a painted scene (all 10 D12 C pictures)
  const full = bust([120, 110, 100], { bgAt: noisy([120, 110, 100], 30) });
  for (let i = 0; i < W * H; i++) full[i * 4 + 3] = 188 + (i % 64);
  const f = K.alphaCut(full, W, H);
  assert.deepEqual([f.ok, f.reason], [false, "paintedBg"]); assert.ok(f.m.soft > 0.9);
  // p1-C26: a figure with real transparency on the left half, an opaque painted scene on the right half
  const part = bust(CYAN, { alpha: true });
  for (let y = 0; y < H; y++) for (let x = W / 2; x < W; x++) { const i = (y * W + x) * 4; if (part[i + 3] < 8) { part[i] = 90; part[i + 1] = 100; part[i + 2] = 120; part[i + 3] = 255; } }
  const p = K.alphaCut(part, W, H);
  assert.deepEqual([p.ok, p.reason], [false, "paintedBg"], JSON.stringify(p.m)); assert.ok(p.m.edge > K.KEYCUT_QA.JUNK_MAX);
});

t("transparent road prompt: isolated figure, no scene, lighting; default mode key, transparent listed last", () => {
  const p = K.withAlphaPrompt("A grim vigilante, oil painting of a rainy city. ");
  assert.ok(p.startsWith("A grim vigilante, oil painting of a rainy city.\n--- BACKGROUND ---\n"));
  assert.ok(p.includes("fully transparent") && p.includes("NOTHING behind it") && p.includes("no city") && p.includes("NOT a setting to depict"));
  assert.ok(p.includes(K.DEFAULT_LIGHT));
  assert.ok(K.alphaPrompt({ light: "neon alley" }).includes("as if standing in this scene: neon alley."));
  assert.equal(K.withAlphaPrompt("  "), "  ");
  assert.equal(K.DEFAULT_GEN_BG, "key"); assert.deepEqual([...K.GEN_BG], ["key", "none", "transparent"]);
});

// ------------------------------------------------------------------ rules
t("method chain: chroma / alpha first, ToonOut fallback, never paid by itself", () => {
  assert.deepEqual(K.cutoutChain("key", "openai"), ["chroma", "toonout"]);
  assert.deepEqual(K.cutoutChain("alpha", "toonout"), ["alpha", "toonout"]);
  assert.deepEqual(K.cutoutChain("", "toonout"), ["toonout"]);
  assert.deepEqual(K.cutoutChain("", "openai"), ["openai"]);
  assert.deepEqual(K.cutoutChain("", "bogus"), ["toonout"]);
  assert.deepEqual(K.cutoutChain("", "runware"), ["runware"]);
});

t("genPrep: when a run is painted on a key colour / asks for transparency", () => {
  const base = { applies: true, cutoutOn: true, fast: true };
  assert.deepEqual(K.genPrep({ ...base }), { prep: "key", key: "cyan", why: "" });
  assert.equal(K.genPrep({ ...base, applies: false }).prep, "");
  assert.equal(K.genPrep({ ...base, cutoutOn: false }).why, "noCutout");
  assert.equal(K.genPrep({ ...base, mode: "none" }).why, "off");
  assert.deepEqual(K.genPrep({ ...base, fast: false }), { prep: "", why: "batch" });
  assert.deepEqual(K.genPrep({ ...base, mode: "transparent", canTransparent: true }), { prep: "alpha", why: "" });
  assert.deepEqual(K.genPrep({ ...base, mode: "transparent", canTransparent: false }), { prep: "key", key: "cyan", why: "noTransparent" });
  assert.equal(K.genPrep({ ...base, mode: "bogus" }).prep, "key");
  assert.equal(K.genPrep({ ...base, keyChoice: "green" }).key, "green");
  assert.equal(K.genPrep({ ...base, text: "a hero in a teal suit" }).key, "magenta");
});

t("pickKeyColour: fixed choice, colour words (EN + PL), avoid list", () => {
  assert.equal(K.pickKeyColour({ choice: "magenta", text: "magenta cape" }), "magenta", "a fixed choice wins");
  assert.equal(K.pickKeyColour({ text: "Cyan visor, black armour" }), "magenta");
  assert.equal(K.pickKeyColour({ text: "turkusowy płaszcz i różowe włosy" }), "green");
  assert.equal(K.pickKeyColour({ text: "teal, pink and emerald" }), "cyan", "every key named: the first");
  assert.equal(K.pickKeyColour({ text: "teal, pink and emerald", avoid: ["cyan"] }), "magenta");
  assert.equal(K.pickKeyColour({ text: "greenhouse" }), "cyan", "whole words only");
  assert.equal(K.pickKeyColour({ avoid: ["cyan", "magenta", "green"] }), "cyan");
  assert.deepEqual(K.keysNamedIn("zielony hełm, fioletowa peleryna"), ["magenta", "green"]);
  assert.deepEqual(K.avoidList(["magenta", "cyan"], "green"), ["green", "magenta"]);
  assert.deepEqual(K.avoidList(["x", "cyan"], "bogus"), ["cyan"]);
});

t("prompt addition: background clause + lighting (D9) + the Talking Heads footer last", () => {
  const p = K.withKeyPrompt("A grim vigilante. ", "cyan");
  assert.ok(p.startsWith("A grim vigilante.\n--- BACKGROUND ---\n"));
  assert.ok(p.includes("flat pure cyan (#00FFFF)")); assert.ok(p.includes(K.DEFAULT_LIGHT));
  assert.ok(p.endsWith(K.keyFooter("cyan")), "footer is the last part");
  assert.ok(p.includes("--- TECHNICAL CONSTRAINT ---") && p.includes("No cyan light spill"));
  const l = K.withKeyPrompt("Hero", "magenta", { light: "  a rainy neon alley at night, cold blue rim light... " });
  assert.ok(l.includes("as if standing in this scene: a rainy neon alley at night, cold blue rim light. "));
  assert.ok(l.includes("do NOT paint the scene")); assert.ok(!l.includes(K.DEFAULT_LIGHT));
  assert.ok(l.includes("#FF00FF") && l.includes("no magenta clothing"));
  assert.equal(K.withKeyPrompt("   ", "cyan"), "   ", "empty prompt untouched");
  assert.equal(K.withKeyPrompt("Hero", "orange"), "Hero", "unknown key untouched");
  assert.ok(K.keyPrompt("green", { light: "x".repeat(500) }).length < 1600, "light is capped");
});

t("pipeline settings: genBg default key (D11), key choice auto", () => {
  const s = P.normalizePipelineSettings(null);
  assert.equal(s.genBg, "key"); assert.equal(s.keyColour, "auto");
  const t2 = P.normalizePipelineSettings({ genBg: "transparent", keyColour: "green" });
  assert.equal(t2.genBg, "transparent"); assert.equal(t2.keyColour, "green");
  const t3 = P.normalizePipelineSettings({ genBg: "x", keyColour: true }, { genBg: "none" });
  assert.equal(t3.genBg, "none"); assert.equal(t3.keyColour, "auto");
  // owner decision 2026-11-30: key colour is the default of every type, new and migrated (no genBg saved yet)
  assert.equal(P.normalizePipelineSettings({ cutout: true, depth: false }).genBg, "key", "migrated config");
  assert.equal(P.normalizePipelineSettings({}, { cutout: false }).genBg, "key", "type defaults without genBg");
});

const ALL = { cutout: true, depth: true, background: true, token: true, bust: true };
const by = (steps) => Object.fromEntries(steps.map((s) => [s.id, s]));
t("planSteps: a keyed picture's cutout is free and needs no GPU; no texture = figure as the portrait", () => {
  let s = by(P.planSteps(ALL, { cutoutMethod: "key", cutoutProblem: "noWebGPU", depthEngine: "browser", depthReady: true, thActive: true, keyed: true }));
  assert.equal(s.cutout.on, true); assert.equal(s.cutout.paid, false); assert.equal(s.cutout.reason, "");
  assert.equal(s.background.on, true, "the background step runs without a texture for a keyed picture");
  assert.equal(s.background.mode, "clear");
  s = by(P.planSteps(ALL, { cutoutMethod: "alpha", depthEngine: "browser", depthReady: true, thActive: true, keyed: true, bgTexture: true }));
  assert.equal(s.background.mode, "texture"); assert.equal(s.cutout.paid, false);
  s = by(P.planSteps({ ...ALL, background: false }, { cutoutMethod: "key", depthReady: true, thActive: true, keyed: true, bgTexture: true }));
  assert.equal(s.background.on, true, "the key colour never stays as the portrait"); assert.equal(s.background.mode, "clear");
  s = by(P.planSteps(ALL, { cutoutMethod: "toonout", depthReady: true, thActive: true }));
  assert.equal(s.background.reason, "noTexture"); assert.equal(s.background.mode, "texture");
  s = by(P.planSteps({ ...ALL, cutout: false }, { cutoutMethod: "key", depthReady: true, keyed: true }));
  assert.equal(s.background.reason, "needsCutout");
});

console.log(`test-keycut: ${n} passed`);
