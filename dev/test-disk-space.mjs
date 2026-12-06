// node dev/test-disk-space.mjs — D190-D196 (2026-12-01): (1) upscale tiles of FINISHED jobs are replaced by 1x1
// tombstones (Foundry has no file delete), unfinished jobs keep theirs; (2) cutouts are saved as WebP with alpha (PNG
// only as a fallback); depth maps stay 16-bit PNG. Pure parts run here; the browser parts (canvas WebP, upload, HEAD)
// were checked live on a lane (dev/disk-space-notes.md) and are pinned by source checks below.
// D210-D216 (2026-12-01, owner decision): tiles of an ABANDONED job (discarded / replaced / no record left), finished or
// not, are emptied too; the background sweep needs this world's job.json marker, no record and no batch still writing.
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  canClearTiles, withTilesCleared, resultFileOf, finishedJobDirs, tilesToClear, TILE_FILE_RE, TOMB_MAX_BYTES, JOB_DIR_RE,
  newJobState, withTile, TILE_STATUS, resultName, planUpscale, normalizeUpscaleOptions
} from "../scripts/upscale/upscale-core.mjs";
import { cutoutWebp, CUTOUT_WEBP_QUALITY } from "../scripts/cutout/cutout-core.mjs";
import { exactFileName, sniffMime } from "../scripts/save-image.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
// the slug saveImageBlobEx applies to a result name (save-image.mjs slug; copied: save-image imports Foundry-free code only)
const { slug } = await import("../scripts/save-image.mjs");

function job({ n = 4, done = n, result = "", applied = false, tilesCleared = false, jobId = "AbCdEfGh1234" } = {}) {
  const plan = { tiles: Array.from({ length: n }, (_, i) => ({ idx: i })), srcW: 100, srcH: 100, out: { width: 200, height: 200, scale: 2 }, R: 1024, T: 100, O: 16, cols: [0], rows: [0] };
  let st = newJobState({ jobId, levelId: "", src: "a.webp", plan, cfg: { provider: "openai", model: "m" }, opts: {}, dir: `ai-image-gen/upscale/scene-x/${jobId}` });
  for (let i = 0; i < done; i++) st = withTile(st, i, TILE_STATUS.done, { path: `${st.dir}/t-00-0${i}.png` });
  return { ...st, result, applied, ...(tilesCleared ? { tilesCleared: true } : {}) };
}

// ---------- upscale tiles ----------

await test("canClearTiles: only a complete, stitched job whose tiles are still there", () => {
  assert.equal(canClearTiles(null), false);
  assert.equal(canClearTiles(job({ done: 3 })), false, "unfinished (a tile missing)");
  assert.equal(canClearTiles(job({ done: 3, result: "r.webp" })), false, "a result but a tile not done (cannot happen, still no)");
  assert.equal(canClearTiles(job()), false, "complete but not stitched: the tiles are the only way to the result");
  assert.equal(canClearTiles(job({ result: "r.webp" })), true);
  assert.equal(canClearTiles(job({ result: "r.webp", tilesCleared: true })), false, "already cleared");
  const failedTile = withTile(job({ result: "r.webp" }), 1, TILE_STATUS.failed, { error: "x" });
  assert.equal(canClearTiles(failedTile), false, "a failed tile = not finished");
  const inBatch = withTile(job({ result: "r.webp" }), 2, TILE_STATUS.batch);
  assert.equal(canClearTiles(inBatch), false, "a tile in a batch = not finished");
  assert.equal(canClearTiles({ ...job({ result: "r.webp" }), dir: "" }), false, "no folder");
});

await test("withTilesCleared keeps the record (result, paths, status) and marks it", () => {
  const st = job({ result: "r.webp", applied: true });
  const c = withTilesCleared(st, 5);
  assert.equal(c.tilesCleared, true); assert.equal(c.tilesClearedAt, 5);
  assert.deepEqual(c.paths, st.paths); assert.deepEqual(c.status, st.status); assert.equal(c.result, "r.webp"); assert.equal(c.applied, true);
  assert.equal(st.tilesCleared, undefined, "input not mutated");
});

await test("resultFileOf: matches the saved name of resultName (slug + time suffix), any scale, case-insensitive id", () => {
  const jobId = "4ABWeJPc17V3";
  const saved = (scale) => `ai-image-gen/upscale/scene-industrial-yard/${slug(resultName("worlds/w/maps/industrial-yard.webp", scale, jobId))}-mx2bzmql2bw.webp`;
  // the owner's real names (2026-11-29), and a capped scale (2.81 -> "x2_81" -> slug "x2-81")
  assert.equal(resultFileOf(["ai-image-gen/upscale/scene-industrial-yard/industrial-yard-x2-4abwejpc-mx2bzmql2bw.webp"], jobId), "ai-image-gen/upscale/scene-industrial-yard/industrial-yard-x2-4abwejpc-mx2bzmql2bw.webp");
  assert.equal(resultFileOf(["x/industrial-yard-x4-4afdzhex-mx2c3jq1ell.webp"], "4AfDZHEXfa4k"), "x/industrial-yard-x4-4afdzhex-mx2c3jq1ell.webp");
  for (const s of [2, 3, 4, 2.81, 1.5]) assert.ok(resultFileOf([saved(s)], jobId), `scale ${s}: ${saved(s)}`);
  assert.equal(resultFileOf([saved(2)], "4ABWeJPx17V3"), null, "another job");
  assert.equal(resultFileOf(["x/t-00-00.png", "x/industrial-yard-x2-4abwejpc.webp"], jobId), null, "no time suffix = not a saved result");
  assert.equal(resultFileOf([saved(2)], ""), null);
  assert.equal(resultFileOf([saved(2)], "a.b/c*d+e"), null, "an id that is not alphanumeric is never put into a regex");
});

await test("resultFileOf: a long image name whose id was cut by the 48-char slug -> null (job kept, never a wrong match)", () => {
  const jobId = "Zz9Yy8Xx7Ww6";
  const longSrc = "worlds/w/maps/a-very-long-map-file-name-that-goes-on-and-on-and-on-forever.webp";
  const name = `${slug(resultName(longSrc, 2, jobId))}-mx2bzmql2bw.webp`;
  assert.equal(resultFileOf([`d/${name}`], jobId), null, name);
});

await test("finishedJobDirs: job folders with a result and no record in the world; unfinished and recorded ones kept", () => {
  const root = "ai-image-gen/upscale/scene-industrial-yard";
  const dirs = [`${root}/4ABWeJPc17V3`, `${root}/4AfDZHEXfa4k`, `${root}/UnFinished12`, `${root}/Recorded1234`, `${root}/not-a-job`, `${root}/short`];
  const files = [
    `${root}/industrial-yard-x2-4abwejpc-mx2bzmql2bw.webp`, `${root}/industrial-yard-x4-4afdzhex-mx2c3jq1ell.webp`,
    `${root}/industrial-yard-x2-recorded-mx2c3jq1ell.webp`
  ];
  const out = finishedJobDirs({ dirs, files, keep: new Set(["Recorded1234"]) });
  assert.deepEqual(out.map((j) => j.jobId), ["4ABWeJPc17V3", "4AfDZHEXfa4k"]);
  assert.equal(out[0].dir, `${root}/4ABWeJPc17V3`);
  assert.equal(out[0].result, files[0]);
  // the recorded job is cleared only through its own record (clearTilesOf), which remembers tilesCleared
  assert.deepEqual(finishedJobDirs({ dirs, files, keep: new Set(["4ABWeJPc17V3", "4AfDZHEXfa4k", "Recorded1234"]) }), []);
  assert.deepEqual(finishedJobDirs({ dirs: [`${root}/4ABWeJPc17V3/`], files }).map((j) => j.dir), [`${root}/4ABWeJPc17V3`], "trailing slash");
  assert.deepEqual(finishedJobDirs({}), []);
});

await test("tilesToClear: tile files only, already-tombstoned ones skipped, unknown size = clear again (70 B, harmless)", () => {
  const d = "ai-image-gen/upscale/s/AbCdEfGh1234";
  const files = [`${d}/t-00-00.png`, `${d}/t-00-01.webp`, `${d}/t-01-00.jpg`, `${d}/t-01-01.png`, `${d}/notes.png`, `${d}/t-1-1.png`, `${d}/result-x2-abcdefgh-123.webp`];
  const sizes = new Map([[`${d}/t-00-00.png`, 9605872], [`${d}/t-00-01.webp`, 70], [`${d}/t-01-00.jpg`, TOMB_MAX_BYTES + 1]]);
  assert.deepEqual(tilesToClear(files, sizes), [`${d}/t-00-00.png`, `${d}/t-01-00.jpg`, `${d}/t-01-01.png`]);
  assert.ok(TILE_FILE_RE.test("t-00-00.png") && TILE_FILE_RE.test("t-12-03.WEBP") && !TILE_FILE_RE.test("t-00-00.gif") && !TILE_FILE_RE.test("x-t-00-00.png"));
  assert.ok(JOB_DIR_RE.test("4ABWeJPc17V3") && !JOB_DIR_RE.test("4ABWeJPc17V") && !JOB_DIR_RE.test("../aaaaaaaaaa"));
});

await test("flow source: clean-up wired to Use / replacing a stitched job / discard / sweep; stitch refuses emptied tiles", () => {
  const s = src("scripts/upscale/upscale-flow.mjs");
  const fn = (name) => { const i = s.indexOf(name); assert.ok(i >= 0, name); return s.slice(i, s.indexOf("\n}\n", i)); };
  assert.match(fn("export async function useResult"), /clearTilesOf\(t\)/);
  // D210 (2026-12-01): replacing / discarding empties the old job's tiles whatever its state (pinned in the D210 test below)
  assert.match(fn("export async function startJob"), /clearAbandonedTiles\(old\)/);
  assert.match(fn("export async function discardJob"), /clearAbandonedTiles\(st\)/);
  assert.match(fn("export async function stitchJob"), /st\.tilesCleared\) throw/);
  assert.match(fn("export async function prepareUpscale"), /sweepTiles\(t\)/);
  const clear = fn("export async function clearJobTiles");
  assert.match(clear, /isJobDir\(d\)/, "only a job folder under ai-image-gen/upscale/");
  const isJob = s.slice(s.indexOf("const isJobDir"), s.indexOf("\n", s.indexOf("const isJobDir")));
  assert.match(isJob, /startsWith\(UPSCALE_ROOT\)/, "only folders under ai-image-gen/upscale/");
  assert.match(isJob, /JOB_DIR_RE\.test/, "only a job folder");
  assert.match(isJob, /!d\.includes\("\.\."\)/);
  assert.match(clear, /fileBytes\(result\)[\s\S]*TOMB_MAX_BYTES[\s\S]*no-result/, "the result must be on the server first");
  const tomb = fn("async function tombstoneTiles");
  assert.match(tomb, /tilesToClear\(/);
  assert.match(tomb, /tombstoneFile\(f\)/);
  assert.match(fn("export function sweepTiles"), /st\?\.applied && canClearTiles\(st\)[\s\S]*sweepJobDirs\(/);
  // runTiles / Steppe / Runware / batch still save tiles under the job folder with fixed names (resume without paying again)
  assert.equal((s.match(/saveImageBlobEx\([^)]*dir: st\.dir, name: tile\.name, passthrough: true, exactName: true, ifExists: "reuse"/g) ?? []).length, 3);
  const app = src("scripts/upscale/upscale-app.mjs");
  assert.match(app, /canStitch: [^\n]*!job\.tilesCleared/);
  assert.match(src("templates/upscale-dialog.hbs"), /\{\{#if tilesCleared\}\}/);
});

// ---------- D210-D216 (2026-12-01): tiles of an ABANDONED unfinished job are emptied too ----------
const core = await import("../scripts/upscale/upscale-core.mjs");
const W = "invincible";

await test("D211 job marker: job.json names the world and the job; only an exact match owns the folder", () => {
  assert.equal(core.JOB_MARKER, "job.json");
  assert.ok(!core.TILE_FILE_RE.test(core.JOB_MARKER), "the marker is never a tile (never tombstoned)");
  const m = core.jobMarker({ jobId: "AbCdEfGh1234", world: W, uuid: "Scene.x", flag: "upscale", createdAt: 7 });
  assert.deepEqual(m, { v: 1, kind: "upscale-job", jobId: "AbCdEfGh1234", world: W, uuid: "Scene.x", flag: "upscale", createdAt: 7 });
  assert.equal(core.markerOwns(m, { jobId: "AbCdEfGh1234", world: W }), true);
  assert.equal(core.markerOwns(m, { jobId: "AbCdEfGh1234", world: "other-world" }), false, "another world's job");
  assert.equal(core.markerOwns(m, { jobId: "ZZCdEfGh1234", world: W }), false, "a marker copied into another folder");
  assert.equal(core.markerOwns({ ...m, v: 2 }, { jobId: "AbCdEfGh1234", world: W }), false, "unknown version");
  assert.equal(core.markerOwns({ ...m, kind: "x" }, { jobId: "AbCdEfGh1234", world: W }), false);
  assert.equal(core.markerOwns(null, { jobId: "AbCdEfGh1234", world: W }), false);
  assert.equal(core.markerOwns(m, { jobId: "AbCdEfGh1234", world: "" }), false, "no world id = never");
});

await test("D212 upscaleJobIdsOf: every upscale job state in a document's module flags (portrait, prototype token, any other key)", () => {
  assert.deepEqual(core.upscaleJobIdsOf(null), []);
  assert.deepEqual(core.upscaleJobIdsOf({}), []);
  const f = {
    upscale: { jobId: "AAAAAAAAAAAA", dir: "ai-image-gen/upscale/actor-x/AAAAAAAAAAAA" },
    upscaleToken: { jobId: "BBBBBBBBBBBB", dir: "" },
    later: { jobId: "CCCCCCCCCCCC", dir: "ai-image-gen/upscale/actor-x/CCCCCCCCCCCC" },
    depth: { jobId: "not-upscale", dir: "ai-image-gen/_depth/x" },
    junk: "x", nul: null
  };
  assert.deepEqual(core.upscaleJobIdsOf(f).sort(), ["AAAAAAAAAAAA", "BBBBBBBBBBBB", "CCCCCCCCCCCC"]);
});

await test("D213 busyJobIds: jobs a batch can still write tiles for (not terminal, or a save retry pending); others free", () => {
  const rec = (status, ids, extra = {}) => ({ status, items: ids.map((id) => ({ id, meta: { apply: core.UPSCALE_APPLY_ID, payload: { jobId: id.split("-")[0], idx: 0 } } })), ...extra });
  const stillWrites = (r) => !["done", "error", "cancelled"].includes(r.status) || !!r.retry;
  const recs = [
    rec("pending", ["AAAAAAAAAAAA-0", "AAAAAAAAAAAA-1"]), rec("done", ["BBBBBBBBBBBB-0"]), rec("done", ["CCCCCCCCCCCC-3"], { retry: true }),
    rec("submitting", ["DDDDDDDDDDDD-2"]),
    { status: "pending", items: [{ id: "x-1", meta: { apply: "talking-heads", payload: { jobId: "EEEEEEEEEEEE" } } }] },
    { status: "pending", items: [{ id: "FFFFFFFFFFFF-4", meta: { apply: core.UPSCALE_APPLY_ID } }] }   // no payload: the id prefix
  ];
  assert.deepEqual([...core.busyJobIds(recs, stillWrites)].sort(), ["AAAAAAAAAAAA", "CCCCCCCCCCCC", "DDDDDDDDDDDD", "FFFFFFFFFFFF"]);
  assert.deepEqual([...core.busyJobIds(null, stillWrites)], []);
});

await test("D214 sweepJobDirs: an orphan UNFINISHED job is emptied only with this world's marker, no record, no batch writing", () => {
  const root = "ai-image-gen/upscale/scene-x";
  const ids = { orphan: "Orphan000001", other: "OtherWorld01", busy: "BatchBusy001", rec: "Recorded0001", nomk: "NoMarker0001", bad: "BadMarker001", fin: "Finished0001", finmk: "FinMarked001", stole: "StolenMark01" };
  const dirs = [...Object.values(ids).map((i) => `${root}/${i}`), `${root}/not-a-job`];
  const files = [`${root}/map-x2-finished-mx2bzmql2bw.webp`, `${root}/map-x2-finmarke-mx2bzmql2bw.webp`];
  const mk = (jobId, world = W) => core.jobMarker({ jobId, world, uuid: "Scene.x", flag: "upscale", createdAt: 1 });
  const markers = new Map([
    [ids.orphan, mk(ids.orphan)], [ids.other, mk(ids.other, "another-world")], [ids.busy, mk(ids.busy)], [ids.rec, mk(ids.rec)],
    [ids.bad, null], [ids.finmk, mk(ids.finmk)], [ids.stole, mk(ids.orphan)]
  ]);   // NoMarker0001 / Finished0001: no marker file (jobs from before D211)
  const out = core.sweepJobDirs({ dirs, files, keep: new Set([ids.rec]), busy: new Set([ids.busy]), markers, world: W });
  const by = Object.fromEntries(out.map((j) => [j.jobId, j]));
  assert.deepEqual(Object.keys(by).sort(), [ids.finmk, ids.fin, ids.orphan].sort());
  assert.equal(by[ids.orphan].why, "abandoned"); assert.equal(by[ids.orphan].dir, `${root}/${ids.orphan}`);
  assert.equal(by[ids.finmk].why, "abandoned", "marked and stitched: abandoned too (no result check needed)");
  assert.equal(by[ids.fin].why, "finished"); assert.equal(by[ids.fin].result, files[0], "unmarked: only the D192 rule (result on disk)");
  // the same input with this job recorded / another world / a batch on it: nothing
  assert.deepEqual(core.sweepJobDirs({ dirs: [`${root}/${ids.orphan}`], files, keep: new Set([ids.orphan]), busy: new Set(), markers, world: W }), []);
  assert.deepEqual(core.sweepJobDirs({ dirs: [`${root}/${ids.orphan}`], files, keep: new Set(), busy: new Set(), markers, world: "another-world" }), []);
  assert.deepEqual(core.sweepJobDirs({ dirs: [`${root}/${ids.fin}`], files, keep: new Set(), busy: new Set([ids.fin]), markers, world: W }), [], "a batch writing into an old finished folder");
  assert.deepEqual(core.sweepJobDirs({ dirs: [`${root}/${ids.orphan}`], files, keep: new Set(), busy: new Set(), markers, world: "" }), [], "no world id");
  assert.deepEqual(core.sweepJobDirs({}), []);
});

await test("D210 flow source: discard / replace empty the abandoned job's tiles (any state) after the record is gone", () => {
  const s = src("scripts/upscale/upscale-flow.mjs");
  const fn = (name) => { const i = s.indexOf(name); assert.ok(i >= 0, name); return s.slice(i, s.indexOf("\n}\n", i)); };
  const discard = fn("export async function discardJob");
  assert.match(discard, /updateState\(t, \(\) => null\)[\s\S]*clearAbandonedTiles\(st\)/, "record removed first, then the tiles");
  assert.doesNotMatch(discard, /canClearTiles/, "unfinished jobs too");
  const start = fn("export async function startJob");
  assert.match(start, /updateState\(t, \(\) => st\)[\s\S]*writeJobMarker\(/, "marker written after the new record");
  assert.match(start, /clearAbandonedTiles\(old\)/);
  assert.doesNotMatch(start, /canClearTiles\(old\)/);
  const ab = fn("export async function clearAbandonedTiles");
  assert.match(ab, /worldJobIds\(\)\.has\(/, "a record in this world (a duplicated document) still resumes it");
  assert.match(ab, /isJobDir\(/, "only a job folder under ai-image-gen/upscale/");
  assert.match(ab, /tombstoneTiles\(/);
  assert.doesNotMatch(ab, /fileBytes\(st\.result\)/, "no result needed: the job can never be resumed");
});

await test("D215 flow source: a run whose job was abandoned (another page / window) stops, never writes into the new job, empties its tiles", () => {
  const s = src("scripts/upscale/upscale-flow.mjs");
  const fn = (name) => { const i = s.indexOf(name); assert.ok(i >= 0, name); return s.slice(i, s.indexOf("\n}\n", i)); };
  for (const name of ["export async function runTiles", "async function runSteppeTiles"]) {
    const body = fn(name);
    assert.doesNotMatch(body, /updateState\(t, \(s\) => withTile\(s,/, `${name}: every tile update checks the jobId`);
    assert.match(body, /abandoned\(t, st0?\)/, `${name}: checks whether its job is still the record`);
    assert.match(body, /finishRun\(/, `${name}: ends through finishRun`);
  }
  assert.match(fn("async function finishRun"), /clearAbandonedTiles\(/);
});

await test("D214 flow source: the sweep reads markers, batches and this world's id, and re-checks the records before each folder", () => {
  const s = src("scripts/upscale/upscale-flow.mjs");
  const fn = (name) => { const i = s.indexOf(name); assert.ok(i >= 0, name); return s.slice(i, s.indexOf("\n}\n", i)); };
  const sw = fn("export function sweepTiles");
  assert.match(sw, /sweepJobDirs\(\{[^}]*markers[^}]*busy: batchBusyJobIds\(\)[^}]*world: game\.world\?\.id/);
  assert.match(sw, /worldJobIds\(\)\.has\(j\.jobId\)\) continue/);
  const w = fn("export function worldJobIds");
  assert.match(w, /\.items/, "owned items of actors");
  assert.match(w, /delta/, "unlinked tokens' actor deltas");
  assert.match(w, /upscaleJobIdsOf/);
});

await test("D216 UI text: discarding / replacing says the tiles are emptied (no 'tiles stay')", () => {
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${lang}.json`));
    for (const k of ["AIIMG.Upscale.DiscardHint", "AIIMG.Upscale.DiscardBody", "AIIMG.Upscale.NewJobBody"]) {
      assert.ok(j[k], `${lang} ${k}`);
      assert.doesNotMatch(j[k], /tiles of an unfinished job stay|otherwise they stay|kafle niedokończonego zostają|inaczej zostają/, `${lang} ${k}`);
      assert.match(j[k], lang === "en" ? /emptied/ : /opróżni/, `${lang} ${k}`);
    }
  }
});

await test("save-image: tombstone = upload of a 1x1 picture of the SAME type under the same name, never re-encoded", () => {
  const s = src("scripts/save-image.mjs");
  const i = s.indexOf("export async function tombstoneFile"), body = s.slice(i, s.indexOf("\n}\n", i));
  assert.match(body, /uploadOrThrow\(dir, new File\(\[blob\], name, \{ type: blob\.type \}\), \{ optimized: true \}\)/);
  assert.match(body, /tombBlob\(name\.split\("\."\)\.pop\(\)\)/);
  assert.doesNotMatch(s, /\bdelete\w*File|unlink|rmdir/, "no fake delete route");
});

await test("TOMB_PNG is a valid 1x1 PNG under TOMB_MAX_BYTES (decodes, same bytes as moinen-maps' TOMB)", async () => {
  const { TOMB_PNG } = await import("../scripts/save-image.mjs");
  assert.equal(sniffMime(TOMB_PNG), "image/png");
  assert.ok(TOMB_PNG.length <= TOMB_MAX_BYTES, `${TOMB_PNG.length}`);
  const { decodePng } = await import("../scripts/img/png.mjs");
  const p = await decodePng(TOMB_PNG);
  assert.equal(p.w, 1); assert.equal(p.h, 1);
  const maps = fs.readFileSync(new URL("../../moinen-maps/scripts/net/stream.mjs", import.meta.url), "utf8");
  const b64 = maps.match(/const TOMB = Uint8Array\.from\(atob\("([^"]+)"\)/)?.[1];
  if (b64) assert.deepEqual([...TOMB_PNG], [...Buffer.from(b64, "base64")]);
});

// ---------- cutout WebP ----------

/** A fake 2D canvas: putImageData records the pixels, convertToBlob answers with the given type. */
function fakeCanvas(answerType, { throws = false } = {}) {
  const seen = {};
  const makeCanvas = (w, h) => ({
    w, h,
    getContext: () => ({ putImageData: (id) => { seen.data = id.data; seen.w = id.width; seen.h = id.height; } }),
    convertToBlob: async (o) => { seen.opts = o; if (throws) throw new Error("no encoder"); return answerType ? new Blob([new Uint8Array(10)], { type: answerType }) : null; }
  });
  const makeImageData = (data, width, height) => ({ data, width, height });
  return { seen, makeCanvas, makeImageData };
}

await test("cutoutWebp: WebP at CUTOUT_WEBP_QUALITY from the straight RGBA; any non-WebP answer / error -> null (PNG fallback)", async () => {
  const r = { rgba: new Uint8ClampedArray(2 * 3 * 4).fill(7), w: 2, h: 3 };
  const ok = fakeCanvas("image/webp");
  const b = await cutoutWebp(r, ok);
  assert.equal(b.type, "image/webp");
  assert.deepEqual(ok.seen.opts, { type: "image/webp", quality: CUTOUT_WEBP_QUALITY });
  assert.equal(ok.seen.w, 2); assert.equal(ok.seen.h, 3); assert.equal(ok.seen.data, r.rgba, "no copy of a Uint8ClampedArray");
  assert.equal(await cutoutWebp(r, fakeCanvas("image/png")), null, "a browser without a WebP encoder answers PNG");
  assert.equal(await cutoutWebp(r, fakeCanvas(null)), null);
  assert.equal(await cutoutWebp(r, fakeCanvas("image/webp", { throws: true })), null);
  assert.equal(await cutoutWebp({ ...r, w: 3 }, fakeCanvas("image/webp")), null, "wrong pixel count");
  // a Uint8Array result (keycut) is viewed, not copied
  const u8 = { rgba: new Uint8Array(16), w: 2, h: 2 };
  const f = fakeCanvas("image/webp");
  await cutoutWebp(u8, f);
  assert.ok(f.seen.data instanceof Uint8ClampedArray && f.seen.data.buffer === u8.rgba.buffer);
});

await test("cutout quality: lossy 0.95 (measured: ~18 % of the PNG, alpha bit-exact, PSNR 45-47 dB); not lossless 1", () => {
  assert.equal(CUTOUT_WEBP_QUALITY, 0.95);
});

await test("cutout file name: WebP bytes get .webp under the same exact stem; old PNG cutouts keep .png", () => {
  const webp = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);
  assert.equal(sniffMime(webp), "image/webp");
  assert.equal(exactFileName("hero_cutout-abc", "image/webp"), "hero_cutout-abc.webp");
  assert.equal(exactFileName("hero_cutout-abc", "image/png"), "hero_cutout-abc.png");
});

await test("cutout flow source: saveCutout saves cutoutFile (WebP, else PNG); depth maps still 16-bit PNG, skipOptimize", () => {
  const f = src("scripts/cutout/cutout-flow.mjs");
  assert.match(f, /export async function cutoutFile\(r\) \{\n  return \(await webpOffPage\(r\)\) \?\? cutoutPng\(r\);/);   // cutoutWebp in the cutout worker, else here (2026-12-03)
  assert.match(f, /return cutoutWebp\(r\);\n\}/);
  assert.match(f, /saveImageBlobEx\(await cutoutFile\(r\), \{ dir, name, passthrough: true, exactName: true \}\)/);
  assert.doesNotMatch(f, /saveImageBlobEx\(await cutoutPng/);
  assert.match(src("scripts/depth/post.mjs"), /encodePng\(\{ width: w, height: h, colorType: 0, bitDepth: 16, raw \}, deflate, \{ filter \}\)/);   // D230: 12 bits in the 16-bit container, filter Up
  assert.match(src("scripts/depth/run.mjs"), /skipOptimize: true/);
});

await test("cutout consumers: none assumes .png / image/png for a cutout path (ai-gen, Talking Heads, map parallax)", () => {
  const roots = ["scripts", "../moinens-talking-heads/scripts", "../moinens-map-parallax/scripts"];
  const hits = [];
  const walk = (d) => {
    let ents; try { ents = fs.readdirSync(new URL(`../${d}/`, import.meta.url), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory()) { if (!/vendor|shared/.test(e.name)) walk(p); continue; }
      if (!/\.m?js$/.test(e.name)) continue;
      const lines = fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8").split("\n");
      lines.forEach((l, i) => { if (/cutout/i.test(l) && /\.png\b|image\/png/.test(l) && !/^\s*(\/\/|\*)/.test(l)) hits.push(`${p}:${i + 1}: ${l.trim()}`); });
    }
  };
  for (const r of roots) walk(r);
  // allowed: the PNG fallback itself, and Talking Heads' own chroma/pose cutouts (its files, not ai-gen's)
  const allowed = [/cutout-flow\.mjs:.*(cutoutPng|encodePng|image\/png)/, /cutout-flow\.mjs:.*previewUrl|convertToBlob\(\{ type: "image\/png" \}\)/, /moinens-talking-heads\/scripts\/expr\//];
  const bad = hits.filter((h) => !allowed.some((a) => a.test(h)));
  assert.deepEqual(bad, []);
});

console.log(`test-disk-space: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
