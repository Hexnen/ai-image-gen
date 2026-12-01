// 2026-12-01 Steppe (local ComfyUI upscaler) as an Upscale engine and the pipeline's first step: pure rules
// (scripts/upscale/steppe-core.mjs), the Steppe plan of upscale-core, the job state, the pipeline step, and the ComfyUI
// client (scripts/upscale/steppe.mjs) against a MOCK fetch (no network). Run from the module folder: node dev/test-steppe.mjs
import assert from "node:assert/strict";
const S = await import("../scripts/upscale/steppe-core.mjs");
const U = await import("../scripts/upscale/upscale-core.mjs");
const P = await import("../scripts/pipeline/pipeline-core.mjs");
const C = await import("../scripts/pipeline/current-core.mjs");
const client = await import("../scripts/upscale/steppe.mjs");

let n = 0;
const t = async (name, fn) => { await fn(); n++; };

await t("hff, passes, tile size", () => {
  assert.equal(S.normalizeHff(undefined), 0.9);
  assert.equal(S.normalizeHff("0.456"), 0.46);
  assert.equal(S.normalizeHff(5), 1);
  assert.equal(S.normalizeHff(-3), -1);
  assert.equal(S.normalizeHff("x", 0.5), 0.5);
  assert.equal(S.passesFor(2), 1); assert.equal(S.passesFor(1.4), 1);
  assert.equal(S.passesFor(3), 2); assert.equal(S.passesFor(4), 2);
  assert.equal(S.steppeTile(2), 1024); assert.equal(S.steppeTile(3), 512); assert.equal(S.steppeTile(4), 512);
});

await t("padding to the VAE grid and its crop", () => {
  assert.deepEqual(S.padSize(941, 1024), { w: 944, h: 1024 });
  assert.deepEqual(S.padSize(1, 17), { w: 16, h: 32 });
  // a 941x1024 tile padded to 944x1024 comes back 1888x2048: the tile is the left 1882 px
  assert.deepEqual(S.padCrop(941, 1024, 1888, 2048), { sx: 0, sy: 0, sw: 1882, sh: 2048 });
  // ×4 of a padded 500x300 (512x304)
  assert.deepEqual(S.padCrop(500, 300, 2048, 1216), { sx: 0, sy: 0, sw: 2000, sh: 1200 });
});

await t("graph: one / two passes, plain / tiled VAE, temp output, never a download name", () => {
  const g1 = S.steppeGraph({ image: "moinens-ai-gen/a.png", passes: 1, hff: 0.7, seed: 4 });
  const ups = (g) => Object.values(g).filter((x) => x.class_type === "SteppeUpscaleLatent");
  assert.equal(ups(g1).length, 1);
  assert.equal(ups(g1)[0].inputs.hff, 0.7); assert.equal(ups(g1)[0].inputs.seed, 4); assert.equal(ups(g1)[0].inputs.spatial, true);
  assert.equal(g1[4].inputs.model_name, S.STEPPE_MODEL);
  assert.equal(g1[3].class_type, "VAEEncode"); assert.equal(g1[20].class_type, "VAEDecode");
  const gt = S.steppeGraph({ image: "a", tiledVae: true });
  assert.equal(gt[3].class_type, "VAEEncodeTiled"); assert.equal(gt[20].class_type, "VAEDecodeTiled"); assert.equal(gt[20].inputs.tile_size, S.VAE_TILE);
  assert.equal(g1[30].class_type, "PreviewImage");
  const g2 = S.steppeGraph({ image: "x.png", passes: 2 });
  const u2 = ups(g2);
  assert.equal(u2.length, 2);
  assert.deepEqual(u2[1].inputs.latent, ["10", 0], "chained");
  assert.deepEqual(g2[20].inputs.samples, ["11", 0]);
  assert.equal(ups(S.steppeGraph({ image: "x", passes: 9 })).length, 2, "at most two passes");
});

await t("readiness verdict", () => {
  assert.deepEqual(S.steppeVerdict({ reach: false }), { ok: false, reason: "down" });
  assert.equal(S.steppeVerdict({ reach: true, nodes: false }).reason, "nodes");
  assert.equal(S.steppeVerdict({ reach: true, nodes: true, models: ["other.safetensors"], vaes: [S.STEPPE_VAE] }).reason, "model");
  assert.equal(S.steppeVerdict({ reach: true, nodes: true, models: [S.STEPPE_MODEL], vaes: [] }).reason, "vae");
  assert.equal(S.steppeVerdict({ reach: true, nodes: true, models: [S.STEPPE_MODEL], vaes: [S.STEPPE_VAE] }).ok, true);
});

await t("history entry", () => {
  assert.deepEqual(S.historyResult(undefined), { done: false });
  assert.deepEqual(S.historyResult({ status: { completed: false }, outputs: {} }), { done: false });
  assert.equal(S.historyResult({ status: { status_str: "success", completed: true }, outputs: { 30: { images: [{ filename: "a.png", subfolder: "", type: "temp" }] } } }).image.filename, "a.png");
  const e = S.historyResult({ status: { status_str: "error", completed: false, messages: [["execution_error", { exception_message: "CUDA out of memory" }]] } });
  assert.equal(e.done, true); assert.match(e.error, /out of memory/);
});

await t("upscale-core: Steppe plan (native tiles, not square-clamped, passes)", () => {
  const p = U.planUpscale({ srcW: 941, srcH: 1672, R: U.requestEdge(S.STEPPE), opts: { scale: 2, maxEdge: 4096 }, engine: S.STEPPE });
  assert.equal(p.engine, S.STEPPE); assert.equal(p.passes, 1); assert.equal(p.T, 1024);
  assert.equal(p.cols.length, 1); assert.equal(p.cols[0].size, 941, "the short side is one tile");
  assert.equal(p.rows.length, 2);
  assert.equal(p.out.width, 1882); assert.equal(p.out.height, 3344);
  const m = U.planUpscale({ srcW: 1080, srcH: 1920, R: 2048, opts: { scale: 4, maxEdge: 8192 }, engine: S.STEPPE });
  assert.equal(m.passes, 2); assert.equal(m.T, 512); assert.equal(m.out.width, 4320);
  // a paid model's plan is unchanged (square tile clamped to the short side)
  const o = U.planUpscale({ srcW: 941, srcH: 1672, R: 2048, opts: { scale: 2, maxEdge: 4096 } });
  assert.equal(o.engine, ""); assert.equal(o.T, 941);
  // ×3: two passes on 512 px tiles, the stitcher shrinks 4× to 3×
  const s3 = U.planUpscale({ srcW: 600, srcH: 600, R: 2048, opts: { scale: 3, maxEdge: 4096 }, engine: S.STEPPE });
  assert.equal(s3.passes, 2); assert.equal(s3.out.width, 1800);
});

await t("upscale-core: settings and job state with Steppe", () => {
  const s = U.normalizeUpscaleSettings({ provider: "steppe", hff: "0.5" });
  assert.equal(s.provider, "steppe"); assert.equal(s.hff, 0.5);
  assert.equal(U.normalizeUpscaleSettings({ provider: "bogus" }).provider, "");
  assert.equal(U.normalizeUpscaleSettings({}).hff, 0.9);
  const plan = U.planUpscale({ srcW: 941, srcH: 1672, R: 2048, opts: { scale: 2, maxEdge: 4096 }, engine: S.STEPPE });
  const cfg = { provider: "steppe", model: S.STEPPE_MODEL, quality: "", imageSize: "", hff: 0.9 };
  const st = U.newJobState({ jobId: "j1", src: "a.webp", plan, cfg, opts: { scale: 2, maxEdge: 4096 }, dir: "d" });
  assert.equal(st.hff, 0.9); assert.equal(U.engineOf(st), S.STEPPE);
  assert.equal(U.sameJob(st, { src: "a.webp", plan, cfg, opts: { scale: 2, maxEdge: 4096 }, field: "", prompt: "" }), true);
  assert.equal(U.sameJob(st, { src: "a.webp", plan, cfg: { ...cfg, hff: 0.5 }, opts: { scale: 2, maxEdge: 4096 }, field: "", prompt: "" }), false, "another sharpness = a new job");
  assert.equal(U.engineOf({ provider: "openai" }), "");
  // a paid job state has no hff field
  assert.equal("hff" in U.newJobState({ jobId: "j2", src: "a", plan, cfg: { provider: "openai", model: "m" }, opts: {}, dir: "d" }), false);
});

await t("pipeline: upscale step first, free, skipped with the reason", () => {
  const ALL = { upscale: true, cutout: true, depth: true, background: true, token: true, bust: true };
  const by = (x) => Object.fromEntries(x.map((s) => [s.id, s]));
  let s = by(P.planSteps(ALL, { thActive: true, depthReady: true }));
  assert.equal(s.upscale.on, true); assert.equal(s.upscale.paid, false);
  assert.equal(P.planSteps(ALL, {})[0].id, "upscale");
  s = by(P.planSteps(ALL, { upscaleProblem: "down", thActive: true }));
  assert.equal(s.upscale.on, false); assert.equal(s.upscale.reason, "steppeDown");
  assert.equal(s.cutout.on, true, "the chain goes on");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "model" })).upscale.reason, "steppeModel");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "bigEnough" })).upscale.reason, "bigEnough");
  assert.equal(by(P.planSteps(ALL, { isActor: false })).upscale.reason, "notActor");
  assert.equal(by(P.planSteps({ ...ALL, upscale: false }, {})).upscale.reason, "off");
  assert.equal(P.chainPrice(P.planSteps(ALL, {})).total, 0);
  // the bust still keys on the cutout (not on the first step any more)
  s = by(P.planSteps({ ...ALL, cutout: false }, { thActive: true }));
  assert.equal(s.bust.reason, "needsCutout"); assert.equal(s.upscale.on, true);
  // a re-run that reuses the figure / depth map does not upscale
  const cur = C.currentPlan(P.planSteps(ALL, { thActive: true }), { figure: { cutout: "c.webp" } }, {});
  assert.equal(by(cur).upscale.reason, "reuse");
  assert.equal(by(C.currentPlan(P.planSteps(ALL, {}), { figure: null }, { depth: true })).upscale.reason, "reuse");
  assert.equal(by(C.currentPlan(P.planSteps(ALL, {}), { figure: null }, {})).upscale.on, true);
});

// ---------- client against a mock ComfyUI ----------

function mockComfy({ up = true, nodes = true, models = [S.STEPPE_MODEL], vaes = [S.STEPPE_VAE], failRun = "" } = {}) {
  const calls = [];
  let polls = 0;
  const json = (v, status = 200) => ({ ok: status < 400, status, json: async () => v, text: async () => JSON.stringify(v), blob: async () => new Blob([JSON.stringify(v)]) });
  const fetchFn = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, method: init.method ?? "GET", body: init.body });
    if (!up) throw new TypeError("fetch failed");
    const p = u.pathname;
    if (p === "/object_info/SteppeUpscaleLatent") return json(nodes ? { SteppeUpscaleLatent: {} } : {});
    if (p === "/models/latent_upscale_models") return json(models);
    if (p === "/models/vae") return json(vaes);
    if (p === "/upload/image") return json({ name: "x.png", subfolder: "moinens-ai-gen", type: "input" });
    if (p === "/prompt") return json({ prompt_id: "pid1", number: 1, node_errors: {} });
    if (p === "/history/pid1") {
      polls++;
      if (polls < 2) return json({});
      if (failRun) return json({ pid1: { status: { status_str: "error", completed: false, messages: [["execution_error", { exception_message: failRun }]] }, outputs: {} } });
      return json({ pid1: { status: { status_str: "success", completed: true }, outputs: { 30: { images: [{ filename: "ComfyUI_temp_1.png", subfolder: "", type: "temp" }] } } } });
    }
    if (p === "/view") return { ok: true, status: 200, blob: async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" }) };
    if (p === "/queue" || p === "/interrupt" || p === "/free") return json({ queue_running: [] });
    return json({ error: "no" }, 404);
  };
  return { fetchFn, calls };
}

await t("client: probe", async () => {
  assert.equal((await client.probeSteppe("http://127.0.0.1:8188", { fetchFn: mockComfy().fetchFn })).ok, true);
  assert.equal((await client.probeSteppe("http://127.0.0.1:8188", { fetchFn: mockComfy({ up: false }).fetchFn })).reason, "down");
  assert.equal((await client.probeSteppe("http://127.0.0.1:8188", { fetchFn: mockComfy({ nodes: false }).fetchFn })).reason, "nodes");
  assert.equal((await client.probeSteppe("http://127.0.0.1:8188", { fetchFn: mockComfy({ models: [] }).fetchFn })).reason, "model");
});

await t("client: upload, queue, poll, fetch the temp image", async () => {
  const m = mockComfy();
  const r = await client.steppeUpscale(new Blob([new Uint8Array(8)], { type: "image/png" }), { url: "http://127.0.0.1:8188", passes: 2, hff: 0.8, seed: 3, fetchFn: m.fetchFn, poll: 1 });
  assert.equal(r.promptId, "pid1"); assert.equal(r.blob.size, 4);
  const q = m.calls.find((c) => c.path === "/prompt");
  const g = JSON.parse(q.body).prompt;
  assert.equal(g[1].inputs.image, "moinens-ai-gen/x.png");
  assert.equal(Object.values(g).filter((x) => x.class_type === "SteppeUpscaleLatent").length, 2);
  assert.ok(m.calls.some((c) => c.path.startsWith("/view?") && c.path.includes("type=temp")));
  assert.ok(m.calls.every((c) => !/huggingface|download/i.test(c.path)));
});

await t("client: run error, unreachable, abort", async () => {
  await assert.rejects(client.steppeUpscale(new Blob([]), { url: "http://127.0.0.1:8188", fetchFn: mockComfy({ failRun: "CUDA out of memory" }).fetchFn, poll: 1 }), (e) => e.code === "comfyError" && /out of memory/.test(e.message));
  await assert.rejects(client.steppeUpscale(new Blob([]), { url: "http://127.0.0.1:8188", fetchFn: mockComfy({ up: false }).fetchFn, poll: 1 }), (e) => e.code === "comfyDown");
  const ctl = new AbortController();
  const m = mockComfy();
  const p = client.steppeUpscale(new Blob([]), { url: "http://127.0.0.1:8188", fetchFn: m.fetchFn, poll: 50, signal: ctl.signal, onQueued: () => ctl.abort() });
  await assert.rejects(p, (e) => e.name === "AbortError");
  assert.ok(m.calls.some((c) => c.path === "/queue" && c.method === "POST"), "the queued graph is taken off the queue");
});

console.log(`test-steppe: ${n} passed`);
