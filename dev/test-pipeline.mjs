// 2026-11-30 character pipeline, phase 1: pure rules (scripts/pipeline/pipeline-core.mjs + artUsesCutout).
// Settings, which steps run and why not, the chain price and approval, the token crop and its depth map, failure
// kinds, run states. No Foundry, no network. Run from the module folder: node dev/test-pipeline.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
const P = await import("../scripts/pipeline/pipeline-core.mjs");
const { artUsesCutout } = await import("../scripts/cutout/cutout-core.mjs");

let n = 0;
const t = (name, fn) => { fn(); n++; };

t("defaults (background phase 2, key colour phase 3)", () => {
  assert.deepEqual(P.normalizePipelineSettings(null), { auto: true, upscale: true, cutout: true, depth: true, token: "crop", bust: true, background: true, genBg: "key", keyColour: "auto" });
  const s = P.normalizePipelineSettings({ auto: false, token: "bogus", background: false, keyColour: true }, { depth: false, token: "keep" });
  assert.equal(s.auto, false); assert.equal(s.depth, false); assert.equal(s.token, "keep");
  assert.equal(s.background, false); assert.equal(s.keyColour, "auto", "a boolean is not a key choice");
  assert.deepEqual(P.STEPS, ["upscale", "cutout", "depth", "background", "token", "bust"]);
});

t("runSwitches: dialog row overrides the type", () => {
  assert.deepEqual(P.runSwitches({ token: "keep" }), { upscale: true, cutout: true, depth: true, background: true, token: false, bust: true });
  assert.deepEqual(P.runSwitches({}, { depth: false, bust: "x", background: false, upscale: false }), { upscale: false, cutout: true, depth: false, background: false, token: true, bust: true });
});

const ALL = { upscale: true, cutout: true, depth: true, background: true, token: true, bust: true };
const by = (steps) => Object.fromEntries(steps.map((s) => [s.id, s]));

t("planSteps: free chain", () => {
  const s = by(P.planSteps(ALL, { cutoutMethod: "toonout", depthEngine: "browser", depthReady: true, thActive: true, bgTexture: true }));
  for (const id of P.STEPS) { assert.equal(s[id].on, true, id); assert.equal(s[id].paid, false); assert.equal(s[id].reason, ""); }
});

t("planSteps: reasons", () => {
  let s = by(P.planSteps(ALL, { cutoutMethod: "toonout", cutoutProblem: "noWebGPU", depthEngine: "browser", depthReady: false, thActive: true }));
  assert.equal(s.cutout.reason, "noWebGPU"); assert.equal(s.depth.reason, "needsDownload");
  assert.equal(s.bust.reason, "needsCutout"); assert.equal(s.token.on, true);
  s = by(P.planSteps(ALL, { depthEngine: "browser", thActive: false }));
  assert.equal(s.depth.reason, ""); assert.equal(s.bust.reason, "noTalkingHeads");
  s = by(P.planSteps(ALL, { isActor: false }));
  assert.equal(s.cutout.reason, "notActor"); assert.equal(s.token.reason, "notActor");
  s = by(P.planSteps({ cutout: false, depth: true, token: false, bust: true }, { thActive: true, depthReady: null }));
  assert.equal(s.cutout.reason, "off"); assert.equal(s.cutout.want, false); assert.equal(s.depth.on, true, "unknown readiness is not a block");
  assert.equal(s.bust.reason, "needsCutout");
});

t("planSteps: paid steps + chain price", () => {
  const steps = P.planSteps(ALL, { cutoutMethod: "openai", cutoutPrice: 0.04, depthEngine: "generative", depthPrice: 0.02, thActive: true });
  const s = by(steps);
  assert.equal(s.cutout.paid, true); assert.equal(s.depth.paid, true);
  const c = P.chainPrice(steps);
  assert.ok(Math.abs(c.total - 0.06) < 1e-9); assert.equal(c.parts.length, 2);
  assert.deepEqual(P.approvalOf(steps), { cutout: 0.04, depth: 0.02 });
  const none = by(P.planSteps(ALL, { cutoutMethod: "openai", cutoutPrice: null, depthEngine: "generative", depthPrice: null }));
  assert.equal(none.cutout.reason, "noEstimate"); assert.equal(none.depth.reason, "noEstimate"); assert.equal(none.cutout.price, 0);
});

t("planSteps: background step (phase 2)", () => {
  let s = by(P.planSteps(ALL, { thActive: true, depthReady: true }));
  assert.equal(s.background.reason, "noTexture"); assert.equal(s.background.on, false); assert.equal(s.background.paid, false);
  s = by(P.planSteps({ ...ALL, cutout: false }, { thActive: true, depthReady: true, bgTexture: true }));
  assert.equal(s.background.reason, "needsCutout");
  s = by(P.planSteps({ ...ALL, cutout: false }, { thActive: true, depthReady: true, bgTexture: true, hasFigure: true }));
  assert.equal(s.background.on, true, "a re-composite uses the actor's figure");
  s = by(P.planSteps({ ...ALL, background: false }, { bgTexture: true }));
  assert.equal(s.background.reason, "off");
  s = by(P.planSteps(ALL, { isActor: false, bgTexture: true }));
  assert.equal(s.background.reason, "notActor");
  // free: never in the chain price
  const c = P.chainPrice(P.planSteps(ALL, { cutoutMethod: "openai", cutoutPrice: 0.04, bgTexture: true, depthReady: true }));
  assert.deepEqual(c.parts.map((p) => p.id), ["cutout"]);
});

t("withinApproval: 2 % slack, nothing approved = no", () => {
  assert.equal(P.withinApproval(0.0204, 0.02), true);
  assert.equal(P.withinApproval(0.0205, 0.02), false);
  assert.equal(P.withinApproval(0, 0), false);
  assert.equal(P.withinApproval(0.01, undefined), false);
});

t("tokenCrop: no mask = centred top square", () => {
  assert.deepEqual(P.tokenCrop({ w: 1024, h: 1536 }), { x: 0, y: 0, s: 1024 });
  assert.deepEqual(P.tokenCrop({ w: 1536, h: 1024 }), { x: 256, y: 0, s: 1024 });
});

t("tokenCrop: full figure -> head and shoulders, inside the picture", () => {
  const w = 400, h = 600, A = new Float32Array(w * h);
  for (let y = 100; y < 580; y++) for (let x = 150; x < 250; x++) A[y * w + x] = 1;   // a 100x480 figure
  const c = P.tokenCrop({ w, h, A });
  assert.ok(c.s >= 100 && c.s <= 140, `side ${c.s}`);
  assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.s <= w && c.y + c.s <= h);
  assert.ok(c.y <= 100 && c.y >= 80, `top ${c.y}`);
  assert.ok(Math.abs(c.x + c.s / 2 - 200) <= 1, "centred on the head");
  assert.equal(P.figureBox(new Float32Array(w * h), w, h), null);
});

t("cropMap: identity + crop", () => {
  const w = 4, h = 4, D = Float32Array.from({ length: 16 }, (_, i) => i);
  assert.deepEqual(Array.from(P.cropMap(D, w, h, { x: 0, y: 0, s: 4 }, 4)), Array.from(D));
  assert.deepEqual(Array.from(P.cropMap(D, w, h, { x: 2, y: 2, s: 2 }, 2)), [10, 11, 14, 15]);
  const half = P.cropMap(D, w, h, { x: 0, y: 0, s: 4 }, 2);
  assert.equal(half.length, 4); assert.ok(half[0] > 0 && half[3] < 15);
  assert.deepEqual(Array.from(P.alphaFloat(new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 0]), 2)), [1, 0]);
});

t("failureKind + reload", () => {
  assert.equal(P.failureKind({ name: "AbortError" }), "cancelled");
  assert.equal(P.failureKind({ code: "needsDownload" }), "download");
  assert.equal(P.failureKind({ code: "approve" }), "approve");
  assert.equal(P.failureKind({ code: "gpuLost" }), "gpu");
  assert.equal(P.failureKind(new Error("std::bad_alloc")), "gpu");
  assert.equal(P.failureKind(new Error("Device was lost")), "gpu");
  assert.equal(P.failureKind(new Error("HTTP 500")), "other");
  assert.equal(P.freeRetryNeedsReload({ code: "gpuLost" }), true);
  assert.equal(P.freeRetryNeedsReload({ code: "noWebGPU" }), false);
});

t("runState", () => {
  const st = (...a) => a.map((state) => ({ state }));
  assert.equal(P.runState(st("done", "run", "wait")), "running");
  assert.equal(P.runState(st("done", "approve", "fail")), "approve");
  assert.equal(P.runState(st("done", "fail", "wait")), "error");
  assert.equal(P.runState(st("done", "wait")), "waiting");
  assert.equal(P.runState(st("done", "skip")), "done");
});

t("artUsesCutout v1/v2", () => {
  assert.equal(artUsesCutout({ cutout: "a.webp" }, "a.webp"), true);
  assert.equal(artUsesCutout({ cutout: "b.webp" }, "a.webp"), false);
  assert.equal(artUsesCutout({ v: 2, sets: { base: { default: "x", items: { x: { img: "a.webp" } } } } }, "a.webp"), true);
  assert.equal(artUsesCutout({ v: 2, sets: { base: { default: "x", items: { x: { img: "c.webp" } } } } }, "a.webp"), false);
  assert.equal(artUsesCutout(null, "a.webp"), false);
});

t("pixelKeepers (2026-12-02 memory): unfinished runs and the newest retryable finished ones keep their pixels; the rest drop them", () => {
  const st = (...x) => x.map((state) => ({ state }));
  const runs = [
    { id: "a", at: 1, finished: true, steps: st("done", "done") },
    { id: "b", at: 2, finished: true, steps: st("done", "fail") },
    { id: "c", at: 3, finished: true, steps: st("approve", "skip") },
    { id: "d", at: 4, finished: true, steps: st("done", "fail") },
    { id: "e", at: 5, finished: false, steps: st("done", "run") },
    { id: "f", at: 0, finished: false, steps: st("wait") }
  ];
  assert.deepEqual([...P.pixelKeepers(runs)].sort(), ["c", "d", "e", "f"], "two newest retryable (d, c) + every unfinished");
  assert.deepEqual([...P.pixelKeepers(runs, 0)].sort(), ["e", "f"]);
  assert.equal(P.PIXEL_KEEP_RUNS, 2);
  assert.equal(P.pixelKeepers([]).size, 0);
  // a whole batch of finished runs keeps nothing: memory no longer grows with the batch
  const batch = Array.from({ length: 30 }, (_, i) => ({ id: `r${i}`, at: i, finished: true, steps: st("done", "done", "skip") }));
  assert.equal(P.pixelKeepers(batch).size, 0);
  const src = fs.readFileSync(new URL("../scripts/pipeline/pipeline-run.mjs", import.meta.url), "utf8");
  assert.match(src, /emit\(run\);\n  lighten\(\);\n\}/, "lighten after every finished execute");
  assert.match(src, /if \(run\.ctx\.light\) await rehydrate\(run\);/, "a retry reads the pixels back first");
});

console.log(`test-pipeline: ${n} passed`);
