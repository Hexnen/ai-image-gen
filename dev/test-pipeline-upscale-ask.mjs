// node dev/test-pipeline-upscale-ask.mjs — D220-D226 (2026-12-01, owner decision): the character pipeline's upscale
// step asks the GM before it replaces an UNFINISHED upscale job that has PAID tiles (done or sent in a batch by a paid
// engine). It never pops a dialog by itself: the step stops at "Do akceptacji" with the choices in the step list (the
// rest of the chain waits; the queue moves on), one notification says so. Without paid tiles nothing changes.
// Pure rules (upscale-core paidTilesOf, pipeline-core upscaleReplaceVerdict) run here; the runner and the window are
// pinned by source checks (they need Foundry; checked live on a lane, dev/disk-space-notes.md D220+).
import assert from "node:assert/strict";
import fs from "node:fs";
import { newJobState, withTile, TILE_STATUS } from "../scripts/upscale/upscale-core.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const U = await import("../scripts/upscale/upscale-core.mjs");
const P = await import("../scripts/pipeline/pipeline-core.mjs");

function job({ n = 4, done = 0, batch = 0, provider = "openai", result = "", tilesCleared = false, jobId = "OldJob123456", spent = 0, srcPath = "a.webp" } = {}) {
  const plan = { tiles: Array.from({ length: n }, (_, i) => ({ idx: i })), srcW: 100, srcH: 100, out: { width: 200, height: 200, scale: 2 }, R: 1024, T: 100, O: 16, cols: [0], rows: [0] };
  let st = newJobState({ jobId, levelId: "", src: srcPath, plan, cfg: { provider, model: "m" }, opts: {}, dir: `ai-image-gen/upscale/actor-x/${jobId}` });
  let i = 0;
  for (; i < done; i++) st = withTile(st, i, TILE_STATUS.done, { path: `${st.dir}/t-00-0${i}.png` });
  for (let k = 0; k < batch; k++, i++) st = withTile(st, i, TILE_STATUS.batch);
  return { ...st, result, spent, ...(tilesCleared ? { tilesCleared: true } : {}) };
}

await test("paidTilesOf: done + batch tiles of an unfinished job of a paid engine", () => {
  assert.equal(typeof U.paidTilesOf, "function", "upscale-core exports paidTilesOf");
  assert.equal(U.paidTilesOf(null).tiles, 0);
  assert.equal(U.paidTilesOf(job()).tiles, 0, "nothing done yet");
  const p = U.paidTilesOf(job({ done: 2, batch: 1, spent: 0.25 }));
  assert.deepEqual(p, { tiles: 3, done: 2, batch: 1, spent: 0.25 });
  assert.equal(U.paidTilesOf(job({ done: 4 })).tiles, 4, "complete but not stitched = unfinished, the tiles are the way to the result");
  assert.equal(U.paidTilesOf(job({ done: 4, result: "r.webp" })).tiles, 0, "stitched: the result stays, nothing paid is lost");
  assert.equal(U.paidTilesOf(job({ done: 4, tilesCleared: true })).tiles, 0, "already emptied");
  assert.equal(U.paidTilesOf(job({ done: 3, provider: "steppe" })).tiles, 0, "Steppe tiles cost nothing");
  const failedOnly = withTile(job(), 0, TILE_STATUS.failed, { error: "x" });
  assert.equal(U.paidTilesOf(failedOnly).tiles, 0, "a failed tile has no picture to lose");
});

await test("upscaleReplaceVerdict: no paid tiles = start as before (no question)", () => {
  assert.equal(typeof P.upscaleReplaceVerdict, "function", "pipeline-core exports upscaleReplaceVerdict");
  assert.equal(P.upscaleReplaceVerdict({ old: null, src: "a.webp" }).act, "start");
  assert.equal(P.upscaleReplaceVerdict({ old: job(), src: "a.webp" }).act, "start");
  assert.equal(P.upscaleReplaceVerdict({ old: job({ done: 2, provider: "steppe" }), src: "b.webp" }).act, "start");
  assert.equal(P.upscaleReplaceVerdict({ old: job({ done: 4, result: "r.webp" }), src: "b.webp" }).act, "start");
});

await test("upscaleReplaceVerdict: paid tiles and no choice yet = ask (with what can be done)", () => {
  const old = job({ done: 2, spent: 0.2 });
  let v = P.upscaleReplaceVerdict({ old, src: "a.webp", resume: { todo: 2, price: 0.18, batchBusy: false } });
  assert.equal(v.act, "ask"); assert.equal(v.canResume, true); assert.equal(v.price, 0.18); assert.equal(v.tiles, 2); assert.equal(v.jobId, old.jobId);
  v = P.upscaleReplaceVerdict({ old, src: "new-portrait.webp", resume: { todo: 2, price: 0.18, batchBusy: false } });
  assert.equal(v.act, "ask"); assert.equal(v.canResume, false); assert.equal(v.whyNot, "otherPicture");
  v = P.upscaleReplaceVerdict({ old: job({ done: 1, batch: 2 }), src: "a.webp", resume: { todo: 1, price: 0.1, batchBusy: true } });
  assert.equal(v.act, "ask"); assert.equal(v.canResume, false); assert.equal(v.whyNot, "batchBusy"); assert.equal(v.batch, 2);
  v = P.upscaleReplaceVerdict({ old, src: "a.webp", resume: null });
  assert.equal(v.canResume, false, "unknown resume cost: never resumed blind");
});

await test("upscaleReplaceVerdict: the GM's choice applies only to the job it was about", () => {
  const old = job({ done: 2 });
  const resume = { todo: 2, price: 0.18, batchBusy: false };
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, choice: { kind: "replace", jobId: old.jobId } }).act, "start");
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, choice: { kind: "skip", jobId: old.jobId } }).act, "skip");
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, choice: { kind: "replace", jobId: "another-job" } }).act, "ask", "a choice about another job never replaces this one");
  // resume: within the approved amount (+2 %) only; a dearer estimate asks again
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, approved: 0.18, choice: { kind: "resume", jobId: old.jobId } }).act, "resume");
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume: { ...resume, price: 0.3 }, approved: 0.18, choice: { kind: "resume", jobId: old.jobId } }).act, "ask");
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, choice: { kind: "resume", jobId: old.jobId } }).act, "ask", "nothing approved");
  // a free resume (every tile done, only the stitching left) needs no approval
  const full = job({ done: 4 });
  assert.equal(P.upscaleReplaceVerdict({ old: full, src: "a.webp", resume: { todo: 0, price: 0, batchBusy: false }, choice: { kind: "resume", jobId: full.jobId } }).act, "resume");
  // resume asked for but no longer possible (another picture now) = ask again
  assert.equal(P.upscaleReplaceVerdict({ old: full, src: "b.webp", resume: { todo: 0, price: 0, batchBusy: false }, choice: { kind: "resume", jobId: full.jobId } }).act, "ask");
  assert.equal(P.upscaleReplaceVerdict({ old, src: "a.webp", resume, choice: { kind: "bogus", jobId: old.jobId } }).act, "ask");
});

await test("runner: asks before startJob, holds the rest of the chain, no dialog of its own", () => {
  const r = src("scripts/pipeline/pipeline-run.mjs");
  const up = r.slice(r.indexOf("async upscale(run, s)"), r.indexOf("async cutout(run, s)"));
  assert.match(up, /upscaleReplaceVerdict\(/, "the step asks the verdict");
  assert.ok(up.indexOf("upscaleReplaceVerdict(") < up.indexOf("startJob("), "verdict before startJob");
  assert.doesNotMatch(up, /if \(!prep\.resumable\) await U\.startJob\(prep\)/, "no unconditional replace any more");
  assert.doesNotMatch(up, /DialogV2/, "the step itself never pops a dialog (batch / background runs)");
  assert.match(up, /state: "approve"/, "stops at Do akceptacji");
  assert.match(up, /notifications/, "says so once (never hangs silently)");
  const ex = r.slice(r.indexOf("async function execute("), r.indexOf("function handleFailure("));
  assert.match(ex, /s\.ask/, "execute stops after a held upscale step (later steps wait)");
  assert.match(r, /export async function decideUpscale\(/);
  const cancel = r.slice(r.indexOf("export function cancelRun("), r.indexOf("const step = "));
  assert.match(cancel, /ask/, "cancel also ends a held question");
  const start = r.slice(r.indexOf("export async function startPipeline("), r.indexOf("export function cancelRun("));
  assert.match(start, /cancelRun\(/, "a new run of the same actor drops a held one");
});

await test("window: the held question's three choices; texts in pl and en", () => {
  const a = src("scripts/pipeline/pipeline-app.mjs");
  assert.match(a, /decideUpscale/);
  for (const k of ["resume", "replace", "skip"]) assert.match(a, new RegExp(`kind: "${k}"`));
  for (const lang of ["pl", "en"]) {
    const j = JSON.parse(src(`lang/${lang}.json`));
    for (const k of ["AIIMG.Pipe.UpAsk.Note", "AIIMG.Pipe.UpAsk.Batch", "AIIMG.Pipe.UpAsk.otherPicture", "AIIMG.Pipe.UpAsk.batchBusy",
      "AIIMG.Pipe.UpAsk.Resume", "AIIMG.Pipe.UpAsk.ResumeFree", "AIIMG.Pipe.UpAsk.Replace", "AIIMG.Pipe.UpAsk.Skip",
      "AIIMG.Pipe.UpAsk.Notice", "AIIMG.Pipe.UpAsk.PaidBody", "AIIMG.Pipe.Why.keptJob", "AIIMG.Pipe.Note.upResumed", "AIIMG.Pipe.UpResumeTiles"]) {
      assert.ok(typeof j[k] === "string" && j[k].length, `${lang}: ${k}`);
    }
  }
});

console.log(`\n${passed} ok, ${failed} failed`);
if (failed) process.exit(1);
