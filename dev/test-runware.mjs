// Runware engine (2026-12-06): scripts/runware/runware-core.mjs + runware-client.mjs and the places that use it (key
// probe, cutout settings, upscale plan, generative depth with provider "runware", pipeline step plan).
// NO network, NO real key: every request goes to a fake fetch that answers with the request / reply shapes of the official
// docs (https://runware.ai/docs/models-api/introduction, .../errors, .../task-polling, model schema.json files, read
// 2026-12-06). Run from the module folder: node dev/test-runware.mjs
import assert from "node:assert/strict";
import * as C from "../scripts/runware/runware-core.mjs";
import { runwareTask, _setRunwareDeps } from "../scripts/runware/runware-client.mjs";
import { probeKey } from "../scripts/key-probe.mjs";
import { planUpscale, engineOf, stitchPad, normalizeUpscaleSettings, requestEdge, paidTilesOf } from "../scripts/upscale/upscale-core.mjs";
import { normalizeDepth } from "../scripts/depth-settings.mjs";
import { genDepthConfig, runGenerativeDepth, runwareDepthEstimate, isRunwareDepth } from "../scripts/depth/generative.mjs";
import { planSteps } from "../scripts/pipeline/pipeline-core.mjs";
import { encodeDepthPng16 } from "../scripts/depth/post.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const KEY = "rw-TEST-key-000000000000";   // placeholder: only ever reaches the fake fetch
const PNG_B64 = Buffer.from(await encodeDepthPng16(new Float32Array(4).fill(0.5), 2, 2)).toString("base64");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A fake fetch: `replies` = list of fn(body) -> {status, json}; records every call. */
function fakeFetch(replies) {
  const calls = [];
  let i = 0;
  const f = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, init, body });
    const r = replies[Math.min(i++, replies.length - 1)];
    const out = typeof r === "function" ? await r(body, init) : r;
    if (out instanceof Error) throw out;
    return { ok: out.status >= 200 && out.status < 300, status: out.status, json: async () => out.json, text: async () => JSON.stringify(out.json) };
  };
  f.calls = calls;
  return f;
}

/** Client seams: records log rows, reservations, booked costs and Pracownia jobs. */
function deps(fetch, { key = KEY, reserve } = {}) {
  const rec = { logs: [], reserved: [], released: 0, booked: [], jobs: 0, jobsEnded: 0, waits: [] };
  let t = 0;
  _setRunwareDeps({
    getKey: () => key,
    reserveBudget: reserve ?? ((usd) => { rec.reserved.push(usd); return () => { rec.released++; }; }),
    recordCost: async (c) => { rec.booked.push(c); },
    logCall: async (e) => { rec.logs.push(e); return { ...e, id: `log${rec.logs.length}` }; },
    redact: (s) => String(s).split(KEY).join("[redacted]"),
    startJob: () => { rec.jobs++; return () => { rec.jobsEnded++; }; },
    fetch,
    now: () => (t += 1000),
    wait: async (ms) => { rec.waits.push(ms); }
  });
  return rec;
}
const img = () => new Blob([Buffer.from(PNG_B64, "base64")], { type: "image/png" });

// ---------------------------------------------------------------- core

await test("catalog: documented AIR ids; defaults BiRefNet General / Real-ESRGAN / ControlNet depth; unknown id -> default", () => {
  assert.equal(C.RUNWARE_URL, "https://api.runware.ai/v1");
  assert.equal(C.DEFAULT_CUTOUT_MODEL, "runware:112@5");
  assert.equal(C.DEFAULT_UPSCALE_MODEL, "runware:504@1");
  assert.equal(C.DEFAULT_DEPTH_MODEL, "runware:controlnet-preprocess@depth");
  for (const tool of ["cutout", "upscale", "depth"]) {
    for (const m of C.runwareModels(tool)) assert.match(m.id, /^[a-z]+:[\w-]+@[\w.]+$/, m.id);
  }
  assert.equal(C.fitRunwareModel("cutout", "runware:109@1"), "runware:109@1");
  assert.equal(C.fitRunwareModel("cutout", "gpt-image-2.5-flare"), "runware:112@5");
  assert.equal(C.fitRunwareModel("upscale", ""), "runware:504@1");
});

await test("prices: x-pricing rows at 1024², linear in pixels above, flat models flat, Topaz by output MP", () => {
  assert.deepEqual(C.estimateTask("cutout", { model: "runware:112@5", w: 1024, h: 1024 }), { usd: 0.0006, guess: false });
  assert.equal(C.estimateTask("cutout", { model: "runware:112@5", w: 512, h: 512 }).usd, 0.0006, "never below the 1024² price");
  assert.equal(C.estimateTask("cutout", { model: "runware:112@5", w: 2048, h: 2048 }).usd, 0.0024);
  assert.equal(C.estimateTask("cutout", { model: "bria:2@1", w: 2048, h: 2048 }).usd, 0.018);
  assert.equal(C.estimateTask("depth", { model: C.DEFAULT_DEPTH_MODEL, w: 1024, h: 1024 }).usd, 0.0013);
  assert.equal(C.estimateTask("depth", { model: C.DEFAULT_DEPTH_MODEL, w: 1149, h: 2048 }).usd, 0.0013, "depth is per image (real call 2026-12-06)");
  assert.equal(C.estimateTask("upscale", { model: "runware:504@1", w: 1024, h: 1024, factor: 2 }).usd, 0.0006);
  assert.equal(C.estimateTask("upscale", { model: "runware:504@1", w: 1024, h: 1024, factor: 3 }).usd, 0.0013, "×3 asks ×4");
  assert.equal(C.estimateTask("upscale", { model: "runware:501@1", w: 1024, h: 1024, factor: 4 }).usd, 0.0179, "CCSR is ×2 only");
  const sw = C.estimateTask("upscale", { model: "runware:503@1", w: 1024, h: 1024, factor: 4 });
  assert.ok(sw.guess && sw.usd > 0.0032, "SwinIR ×4 has no measured row: a scaled guess above the ×2 price");
  assert.equal(C.estimateTask("upscale", { model: "topazlabs:wonder@4", w: 1024, h: 1024, factor: 2 }).usd, 0.0428);
  assert.equal(C.estimateTask("upscale", { model: "topazlabs:wonder@4", w: 1024, h: 1024, factor: 4 }).usd, 0.1284, "4096² = 16.8 MP output -> the 24 MP row");
});

await test("factors: smallest allowed ≥ scale, else the largest; ranges clamp; maxFactor", () => {
  assert.equal(C.upscaleFactor("runware:504@1", 2), 2);
  assert.equal(C.upscaleFactor("runware:504@1", 3), 4);
  assert.equal(C.upscaleFactor("runware:504@1", 2.4), 4);
  assert.equal(C.upscaleFactor("runware:501@1", 4), 2);
  assert.equal(C.upscaleFactor("runware:500@1", 3), 3);
  assert.equal(C.upscaleFactor("runware:500@1", 6), 4);
  assert.equal(C.maxFactor("runware:501@1"), 2);
  assert.equal(C.maxFactor("topazlabs:wonder@4"), 6);
  assert.equal(C.maxFactor("nope"), 0);
});

await test("buildTask: only schema fields, base64 PNG output, includeCost, UUID v4; upscaleFactor only for upscale", () => {
  const allowed = new Set(["taskType", "taskUUID", "model", "inputs", "outputType", "outputFormat", "includeCost", "upscaleFactor"]);
  const cut = C.buildTask("cutout", { model: "runware:112@5", image: "data:image/png;base64,AAAA" });
  assert.equal(cut.taskType, "removeBackground");
  assert.match(cut.taskUUID, UUID_RE);
  assert.deepEqual(cut.inputs, { image: "data:image/png;base64,AAAA" });
  assert.deepEqual([cut.outputType, cut.outputFormat, cut.includeCost, cut.upscaleFactor], ["base64Data", "PNG", true, undefined]);
  const up = C.buildTask("upscale", { model: "runware:504@1", image: "x", factor: 3 });
  assert.deepEqual([up.taskType, up.upscaleFactor], ["upscale", 4]);
  const dp = C.buildTask("depth", { model: C.DEFAULT_DEPTH_MODEL, image: "x" });
  assert.equal(dp.taskType, "controlNetPreprocess");
  for (const t of [cut, up, dp]) for (const k of Object.keys(t)) assert.ok(allowed.has(k), k);
  assert.throws(() => C.buildTask("cutout", { model: "m" }), /no input image/);
  assert.match(C.taskUUID({ getRandomValues: (a) => a.fill(7) }), UUID_RE, "fallback without randomUUID");
});

await test("readReply: base64 / dataURI / guide image / processing / errors / no row", () => {
  const u = "11111111-2222-4333-8444-555555555555";
  let r = C.readReply({ data: [{ taskType: "imageBackgroundRemoval", taskUUID: u, imageUUID: "i1", inputImageUUID: "in1", imageBase64Data: "QUJD", cost: 0.0006 }] }, u);   // real row shape (2026-12-06)
  assert.deepEqual([r.state, r.b64, r.cost, r.uuid, r.mime], ["done", "QUJD", 0.0006, "i1", "image/png"]);
  r = C.readReply({ data: [{ taskUUID: u, guideImageUUID: "g1", guideImageDataURI: "data:image/jpeg;base64,QUJD", inputImageUUID: "x" }] }, u);
  assert.deepEqual([r.state, r.b64, r.mime, r.cost, r.uuid], ["done", "QUJD", "image/jpeg", null, "g1"]);
  r = C.readReply({ data: [{ taskUUID: u, imageURL: "https://im.runware.ai/image/x.png", cost: 0.001 }] }, u);
  assert.deepEqual([r.state, r.b64, r.url], ["done", null, "https://im.runware.ai/image/x.png"]);
  assert.equal(C.readReply({ data: [{ taskUUID: u, status: "processing" }] }, u).state, "processing");
  r = C.readReply({ errors: [{ code: "invalidApiKey", message: "Invalid API key", taskUUID: "N/A" }] }, u);
  assert.deepEqual([r.state, r.code], ["error", "invalidApiKey"]);
  assert.equal(C.readReply({ data: [] }, u).code, "noResult");
  assert.equal(C.readReply({ data: [{ taskUUID: u, status: "error", code: "x", message: "m" }] }, u).code, "x");
});

await test("errorKind: documented statuses / codes", () => {
  assert.equal(C.errorKind(401, "invalidApiKey"), "auth");
  assert.equal(C.errorKind(0, "missingApiKey"), "auth");
  assert.equal(C.errorKind(402), "balance");
  assert.equal(C.errorKind(403), "forbidden");
  assert.equal(C.errorKind(429, "inferenceRateLimitExceeded"), "rate");
  assert.equal(C.errorKind(504), "timeout");
  assert.equal(C.errorKind(503, "serviceOverloaded"), "server");
  assert.equal(C.errorKind(400, "invalidRequest"), "request");
});

// ---------------------------------------------------------------- client

await test("runwareTask: one POST (Bearer key, JSON array), reserve -> log 'runware' with the real cost -> book -> release", async () => {
  const f = fakeFetch([(body) => ({ status: 200, json: { data: [{ taskType: "imageBackgroundRemoval", taskUUID: body[0].taskUUID, imageUUID: "i1", inputImageUUID: "in1", imageBase64Data: PNG_B64, cost: 0.0006 }] } })]);
  const rec = deps(f);
  const r = await runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.0006, size: { w: 2, h: 2 }, caller: "cutout", docName: "Hero cutout", docUuid: "Actor.x", typeKey: "t" });
  assert.equal(f.calls.length, 1);
  const { url, init, body } = f.calls[0];
  assert.equal(url, "https://api.runware.ai/v1");
  assert.equal(init.method, "POST");
  assert.equal(init.credentials, "omit");
  assert.equal(init.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.ok(Array.isArray(body) && body.length === 1);
  assert.equal(body[0].taskType, "removeBackground");
  assert.match(body[0].inputs.image, /^data:image\/png;base64,/);
  assert.ok(!JSON.stringify(body).includes(KEY), "the key goes in the header only");
  assert.equal(r.blob.type, "image/png");
  assert.equal(r.blob.size, Buffer.from(PNG_B64, "base64").length);
  assert.deepEqual([r.cost, r.costKind, r.logId], [0.0006, "actual", "log1"]);
  assert.deepEqual(rec.reserved, [0.0006]);
  assert.deepEqual(rec.booked, [0.0006]);
  assert.equal(rec.released, 1);
  assert.deepEqual([rec.jobs, rec.jobsEnded], [1, 1]);
  const log = rec.logs[0];
  assert.deepEqual([log.provider, log.model, log.route, log.status, log.cost, log.costKind, log.kind, log.caller, log.size], ["runware", "runware:112@5", "removeBackground", "ok", 0.0006, "actual", "fast", "cutout", "2x2"]);
  assert.ok(!JSON.stringify(rec.logs).includes(KEY));
});

await test("no key: refused before anything (no reserve, no fetch, no log); unknown model refused", async () => {
  const f = fakeFetch([{ status: 200, json: {} }]);
  const rec = deps(f, { key: "" });
  await assert.rejects(runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.001 }), (e) => e.code === "no-key" && e.stop === true);
  assert.deepEqual([f.calls.length, rec.reserved.length, rec.logs.length], [0, 0, 0]);
  deps(f);
  await assert.rejects(runwareTask({ tool: "cutout", model: "evil:1@1", image: img(), estimate: 0.001 }), /Runware/);
  assert.equal(f.calls.length, 0);
});

await test("limit: a blocked reservation is logged 'limit-blocked' and nothing is sent", async () => {
  const f = fakeFetch([{ status: 200, json: {} }]);
  const rec = deps(f, { reserve: () => { throw Object.assign(new Error("Daily limit"), { aiimgLimit: true }); } });
  await assert.rejects(runwareTask({ tool: "depth", model: C.DEFAULT_DEPTH_MODEL, image: img(), estimate: 0.0013 }), (e) => e.aiimgLimit && e.aiimgLogged);
  assert.equal(f.calls.length, 0);
  assert.deepEqual([rec.logs[0].kind, rec.logs[0].status, rec.logs[0].cost], ["limit-blocked", "blocked", 0.0013]);
});

await test("401 invalidApiKey: auth error that stops a run, logged as error with cost 0, key never in the message", async () => {
  const f = fakeFetch([{ status: 401, json: { errors: [{ code: "invalidApiKey", message: `Invalid API key ${KEY}`, taskUUID: "N/A" }] } }]);
  const rec = deps(f);
  await assert.rejects(runwareTask({ tool: "upscale", model: "runware:504@1", image: img(), factor: 2, estimate: 0.0006 }), (e) => {
    assert.equal(e.kind, "auth"); assert.equal(e.stop, true); assert.equal(e.status, 401);
    assert.ok(!e.message.includes(KEY), e.message);
    return true;
  });
  assert.deepEqual([rec.logs[0].status, rec.logs[0].cost], ["error", 0]);
  assert.equal(rec.booked.length, 0);
  assert.equal(rec.released, 1);
});

await test("402 / 429: balance stops, rate does not", async () => {
  deps(fakeFetch([{ status: 402, json: { errors: [{ code: "insufficientCredits", message: "Insufficient balance" }] } }]));
  await assert.rejects(runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.001 }), (e) => e.kind === "balance" && e.stop);
  deps(fakeFetch([{ status: 429, json: { errors: [{ code: "inferenceRateLimitExceeded", message: "slow down", retryAfter: 2 }] } }]));
  await assert.rejects(runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.001 }), (e) => e.kind === "rate" && !e.stop);
});

await test("past the 120 s sync window: status processing -> getResponse polls with back-off until the picture", async () => {
  let uuid = "";
  const f = fakeFetch([
    (body) => { uuid = body[0].taskUUID; return { status: 200, json: { data: [{ taskType: "imageUpscale", taskUUID: uuid, status: "processing" }] } }; },
    (body) => { assert.deepEqual(body, [{ taskType: "getResponse", taskUUID: uuid }]); return { status: 200, json: { data: [{ taskUUID: uuid, status: "processing" }] } }; },
    (body) => ({ status: 200, json: { data: [{ taskUUID: body[0].taskUUID, imageUUID: "u", imageBase64Data: PNG_B64, cost: 0.0013, status: "success" }] } })
  ]);
  const rec = deps(f);
  const r = await runwareTask({ tool: "upscale", model: "runware:504@1", image: img(), factor: 4, estimate: 0.0013 });
  assert.equal(f.calls.length, 3);
  assert.equal(r.cost, 0.0013);
  assert.equal(rec.waits.length, 2);
  assert.ok(rec.waits[1] > rec.waits[0], "back-off");
});

await test("no cost in the reply: the estimate is booked, marked estimated", async () => {
  const rec = deps(fakeFetch([(b) => ({ status: 200, json: { data: [{ taskUUID: b[0].taskUUID, guideImageUUID: "g", guideImageBase64Data: PNG_B64 }] } })]));
  const r = await runwareTask({ tool: "depth", model: C.DEFAULT_DEPTH_MODEL, image: img(), estimate: 0.0013 });
  assert.deepEqual([r.cost, r.costKind], [0.0013, "estimated"]);
  assert.deepEqual(rec.booked, [0.0013]);
});

await test("cancel before sending: nothing sent, nothing logged; a network failure after sending keeps the estimate", async () => {
  const ctl = new AbortController(); ctl.abort();
  const f = fakeFetch([{ status: 200, json: {} }]);
  const rec = deps(f);
  await assert.rejects(runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.001, signal: ctl.signal }), (e) => e.name === "AbortError");
  assert.deepEqual([f.calls.length, rec.logs.length, rec.reserved.length], [0, 0, 0]);
  const rec2 = deps(fakeFetch([new TypeError("Failed to fetch")]));
  await assert.rejects(runwareTask({ tool: "cutout", model: "runware:112@5", image: img(), estimate: 0.001 }), (e) => e.kind === "network");
  assert.deepEqual([rec2.logs[0].status, rec2.logs[0].cost, rec2.logs[0].costKind], ["error", 0.001, "estimated"]);
  _setRunwareDeps(null);
});

// ---------------------------------------------------------------- key check

await test("key check: the authentication task alone (POST, no inference); 200 ok, 401 auth", async () => {
  const f = fakeFetch([{ status: 200, json: { data: [] } }]);   // the real answer to a good key (2026-12-06)
  const r = await probeKey("runware", KEY, { fetchImpl: f });
  assert.equal(r.state, "ok");
  const { url, init, body } = f.calls[0];
  assert.equal(url, "https://api.runware.ai/v1");
  assert.equal(init.method, "POST");
  assert.deepEqual(body, [{ taskType: "authentication", apiKey: KEY }]);
  assert.equal((await probeKey("runware", KEY, { fetchImpl: fakeFetch([{ status: 401, json: { errors: [{ code: "invalidApiKey" }] } }]) })).state, "auth");
  assert.equal((await probeKey("runware", "", { fetchImpl: f })).state, "empty");
});

// ---------------------------------------------------------------- upscale plan

await test("upscale: provider runware kept; tiles at their own resolution (1024 source px), stitched with pad 1; paid tiles count", () => {
  assert.equal(normalizeUpscaleSettings({ provider: "runware", model: "runware:500@1" }).provider, "runware");
  assert.equal(requestEdge("runware"), 1024);
  const p = planUpscale({ srcW: 3000, srcH: 2000, R: 1024, opts: { scale: 2, maxEdge: 8192 }, engine: "runware" });
  assert.equal(p.engine, "runware");
  assert.equal(p.T, 1024);
  assert.ok(p.tiles.every((t) => t.w === 1024 && t.h === 1024));
  assert.ok(p.cols.length === 4 && p.rows.length === 3, `${p.cols.length}x${p.rows.length}`);
  const small = planUpscale({ srcW: 600, srcH: 400, R: 1024, opts: { scale: 2 }, engine: "runware" });
  assert.deepEqual([small.tiles.length, small.tiles[0].w, small.tiles[0].h, small.O], [1, 600, 400, 0]);
  const st = { provider: "runware", jobId: "j", status: ["d", "p"], spent: 0.0012 };
  assert.equal(engineOf(st), "runware");
  assert.equal(stitchPad(st, () => 99), 1);
  assert.equal(stitchPad({ provider: "steppe" }, () => 99), 99);
  assert.equal(stitchPad({ provider: "openai" }, () => 99), 0);
  assert.equal(paidTilesOf(st).tiles, 1, "Runware tiles are paid (a new job asks before dropping them)");
});

// ---------------------------------------------------------------- depth

await test("depth settings: engine runware and its AIR id (with @) survive normalisation; the first build's gen.provider runware migrates", () => {
  const d = normalizeDepth({ engine: "runware", runware: { model: "runware:controlnet-preprocess@depth" } });
  assert.deepEqual([d.engine, d.runware.model, d.gen.provider], ["runware", "runware:controlnet-preprocess@depth", "openai"]);
  assert.ok(isRunwareDepth(d));
  // first build (engine generative + gen.provider runware) -> engine runware, model carried, the image-model block back to its default
  const old = normalizeDepth({ engine: "generative", gen: { provider: "runware", model: "runware:controlnet-preprocess@depth", prompt: "my prompt", maxLong: 1536 } });
  assert.deepEqual([old.engine, old.runware.model, old.gen.provider, old.gen.model, old.gen.prompt, old.gen.maxLong], ["runware", "runware:controlnet-preprocess@depth", "openai", "gpt-image-2.5-sunburst", "my prompt", 1536]);
  assert.deepEqual(normalizeDepth(old), old, "idempotent");
  // a type that switched back to the browser keeps the browser: the old Runware provider does not pick an engine
  assert.equal(normalizeDepth({ engine: "browser", gen: { provider: "runware" } }).engine, "browser");
  // nothing but the settings picks Runware: the image-model engine with an OpenAI provider stays the image model
  assert.equal(normalizeDepth({ engine: "generative", gen: { provider: "openai" } }).engine, "generative");
  assert.ok(!isRunwareDepth(normalizeDepth({ engine: "generative" })));
  assert.ok(!isRunwareDepth(normalizeDepth({})), "default engine = browser");
  const c = genDepthConfig(d, { width: 4000, height: 3000 });
  assert.deepEqual([c.provider, c.model, c.width, c.height], ["runware", "runware:controlnet-preprocess@depth", 2048, 1536]);
  const e = runwareDepthEstimate(d, { width: 4000, height: 3000 });
  assert.equal(e.usd, 0.0013, "per image, whatever the size sent (real call 2026-12-06: 2.35 MP booked 0.0013)");
  assert.deepEqual([e.runware, e.source, e.size.width], [true, "table", 2048]);
});

await test("depth: provider runware -> estimate, confirm, ONE deps.runware call (no image model, no style), near = white kept", async () => {
  const w = 8, h = 12;
  const src = { w, h, blob: img() };
  const order = [];
  // the guide image: white at the top (near), black at the bottom (far), 4x6
  const gw = 4, gh = 6, rgba = new Uint8ClampedArray(gw * gh * 4);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) { const v = Math.round(255 * (1 - y / (gh - 1))); rgba.set([v, v, v, 255], (y * gw + x) * 4); }
  const depth = normalizeDepth({ engine: "runware", gen: { styleRef: "style/x.png" } });
  const r = await runGenerativeDepth({ depth, typeKey: "t", name: "hero", img: src, style: { w: 2, h: 2, blob: img(), path: "style/x.png" } }, {
    estimate: () => { throw new Error("no image-model estimate for Runware"); },
    execute: async () => { throw new Error("no image model for Runware"); },
    runware: async (a) => { order.push("runware"); assert.deepEqual([a.model, a.size.w, a.size.h, a.estimate, a.name, a.typeKey], ["runware:controlnet-preprocess@depth", 8, 12, 0.0013, "hero", "t"]); return { blob: img(), cost: 0.0012 }; },
    confirm: async (est) => { order.push("confirm"); assert.equal(est.runware, true); assert.equal(est.usd, 0.0013); assert.equal(est.styleRef, null); return true; },
    decode: async () => ({ rgba, w: gw, h: gh })
  });
  assert.deepEqual(order, ["confirm", "runware"]);
  assert.equal(r.cost, 0.0012);
  assert.equal(r.D.length, w * h);
  assert.ok(r.D[0] > 0.95 && r.D[w * h - 1] < 0.05, "near (white) stays near");
});

await test("depth: a no at the confirmation never calls Runware", async () => {
  let called = 0;
  await assert.rejects(runGenerativeDepth({ depth: normalizeDepth({ engine: "runware" }), name: "x", img: { w: 2, h: 2, blob: img() } }, {
    runware: async () => { called++; return {}; }, confirm: async () => false, decode: async () => null
  }), (e) => e.cancelled === true);
  assert.equal(called, 0);
});

// ---------------------------------------------------------------- pipeline

await test("pipeline plan: a Runware cutout is a paid step with its price", () => {
  const steps = planSteps({ cutout: true, depth: true }, { isActor: true, cutoutMethod: "runware", cutoutPrice: 0.0012, depthEngine: "browser", depthReady: true });
  const cut = steps.find((s) => s.id === "cutout");
  assert.deepEqual([cut.on, cut.paid, cut.price], [true, true, 0.0012]);
});

console.log(`\n${passed} passed`);
