// Live check of D190-D192 (upscale tile clean-up) on a LANE server only (never port 30000, never the owner's Data).
// No provider is called: every tile is the worker's own input tile (an "identity model"), saved exactly where runTiles
// saves a provider tile. Load in the GM page:  const m = await import("/modules/moinens-ai-gen/dev/upscale/tile-cleanup-live.mjs?v=1");
//   await m.phase1({ src })   -> job A finished + used (tiles emptied), job B stitched then replaced (tiles emptied),
//                                job C stitched but its record dropped the OLD way (tiles kept), job D unfinished and dropped
//   (reload the page)
//   await m.phase2()         -> the sweep on the next prepare empties C, keeps D and the current unfinished job E
//   await m.cleanup()        -> deletes the test scene (files stay on the lane)
const F = () => import("../../scripts/upscale/upscale-flow.mjs");
const SCENE = "AIGEN Disk Test";
const sizeOf = async (p) => { const r = await fetch(foundry.utils.getRoute(p), { method: "HEAD", cache: "no-store" }); return Number(r.headers.get("content-length")); };
const listDir = async (dir) => {
  const FP = foundry.applications.apps.FilePicker.implementation;
  try { const r = await FP.browse("data", dir); return (r.files ?? []).map((f) => decodeURIComponent(f)); } catch { return []; }
};
const sizesIn = async (dir) => Object.fromEntries(await Promise.all((await listDir(dir)).map(async (f) => [f.split("/").pop(), await sizeOf(f)])));

/** Fill the current job's tiles with the worker's input tiles (what a perfect model would send back). */
export async function fakeTiles(U, t) {
  const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
  const { withTile, TILE_STATUS } = await import("../../scripts/upscale/upscale-core.mjs");
  const st = U.readState(t);
  const plan = U.planOf(st);
  await U.rpc("load", { url: U.fileUrl(st.src) });
  for (const tile of plan.tiles) {
    const { send } = await U.rpc("tile", { url: U.fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, R: st.R, context: false });
    const { path } = await saveImageBlobEx(send, { dir: st.dir, name: tile.name, passthrough: true, exactName: true, ifExists: "reuse" });
    await U.updateState(t, (s) => withTile(s, tile.idx, TILE_STATUS.done, { path }));
  }
  return U.readState(t);
}

async function newJob(U, t, scale) {
  const prep = await U.prepareUpscale(t, { opts: { scale, maxEdge: 4096, lock: true, align: false, context: false, hint: "" } });
  if (!prep.plan.ok) throw new Error("plan not ok");
  await U.startJob(prep);
  return U.readState(t);
}

export async function phase1({ src }) {
  const U = await F();
  let scene = game.scenes.getName(SCENE);
  if (!scene) scene = await Scene.create({ name: SCENE, width: 1460, height: 980, background: { src }, padding: 0 });
  const lvl = scene.levels?.contents?.[0];
  if (lvl && lvl.background?.src !== src) await lvl.update({ "background.src": src });
  const t = U.targetFor(scene);
  const out = { dir: U.upscaleDir(t) };
  // A: finished and used -> tiles emptied right away
  let st = await newJob(U, t, 2); await fakeTiles(U, t);
  const A = { jobId: st.jobId, dir: st.dir, before: await sizesIn(st.dir) };
  await U.stitchJob(t);
  A.afterStitch = await sizesIn(st.dir);
  A.restitchAllowed = await U.stitchJob(t).then(() => true, (e) => e.message);
  await U.useResult(t);
  A.afterUse = await sizesIn(st.dir);
  A.state = { tilesCleared: U.readState(t).tilesCleared, applied: U.readState(t).applied, result: U.readState(t).result };
  A.resultBytes = await sizeOf(U.readState(t).result);
  A.stitchAfterClear = await U.stitchJob(t).then(() => "stitched (WRONG)", (e) => e.message);
  await U.restoreOriginal(t);
  A.restoreThenUseAgain = await U.useResult(t).then((s) => s.applied, (e) => e.message);
  await U.restoreOriginal(t);
  out.A = A;
  // B: stitched, not used, then replaced by a new job -> tiles emptied (startJob)
  st = await newJob(U, t, 3); await fakeTiles(U, t); await U.stitchJob(t);
  const B = { jobId: st.jobId, dir: st.dir, afterStitch: await sizesIn(st.dir) };
  // C: stitched, record dropped the OLD way (unsetFlag, as before D191) -> tiles left behind like the owner's yard
  st = await newJob(U, t, 4);
  await new Promise((r) => setTimeout(r, 1500));   // B's clean-up runs in the background
  B.afterReplaced = await sizesIn(B.dir);
  out.B = B;
  await fakeTiles(U, t); await U.stitchJob(t);
  const C = { jobId: st.jobId, dir: st.dir, afterStitch: await sizesIn(st.dir) };
  await scene.unsetFlag("moinens-ai-gen", "upscale");
  out.C = C;
  // D: unfinished (half the tiles), record dropped the old way -> must be kept forever by the sweep
  st = await newJob(U, t, 2);
  {
    const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
    const plan = U.planOf(st);
    await U.rpc("load", { url: U.fileUrl(st.src) });
    const tile = plan.tiles[0];
    const { send } = await U.rpc("tile", { url: U.fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, R: st.R, context: false });
    await saveImageBlobEx(send, { dir: st.dir, name: tile.name, passthrough: true, exactName: true });
  }
  out.D = { jobId: st.jobId, dir: st.dir, files: await sizesIn(st.dir) };
  await scene.unsetFlag("moinens-ai-gen", "upscale");
  // E: the current job, unfinished (one tile done) -> kept
  st = await newJob(U, t, 3);
  {
    const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
    const { withTile, TILE_STATUS } = await import("../../scripts/upscale/upscale-core.mjs");
    const plan = U.planOf(st);
    const tile = plan.tiles[0];
    const { send } = await U.rpc("tile", { url: U.fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, R: st.R, context: false });
    const { path } = await saveImageBlobEx(send, { dir: st.dir, name: tile.name, passthrough: true, exactName: true });
    await U.updateState(t, (s) => withTile(s, tile.idx, TILE_STATUS.done, { path }));
  }
  out.E = { jobId: st.jobId, dir: st.dir, files: await sizesIn(st.dir) };
  out.rootFiles = await listDir(out.dir);
  sessionStorage.setItem("aigen-tile-cleanup", JSON.stringify({ C: out.C, D: out.D, E: out.E, dir: out.dir }));
  return out;
}

export async function phase2() {
  const U = await F();
  const prev = JSON.parse(sessionStorage.getItem("aigen-tile-cleanup") ?? "null");
  if (!prev) throw new Error("run phase1 first");
  const scene = game.scenes.getName(SCENE);
  const t = U.targetFor(scene);
  const before = { C: await sizesIn(prev.C.dir), D: await sizesIn(prev.D.dir), E: await sizesIn(prev.E.dir) };
  await U.prepareUpscale(t);               // starts the sweep (background)
  await new Promise((r) => setTimeout(r, 4000));
  const after = { C: await sizesIn(prev.C.dir), D: await sizesIn(prev.D.dir), E: await sizesIn(prev.E.dir) };
  return { before, after, stateJob: U.readState(t)?.jobId, E: prev.E.jobId };
}

export async function cleanup() {
  const s = game.scenes.getName(SCENE);
  if (s) await s.delete();
  sessionStorage.removeItem("aigen-tile-cleanup");
  return "scene deleted";
}

// ---------- D210-D216 (2026-12-01): abandoned UNFINISHED jobs are emptied too ----------
// Needs the stand-in ComfyUI for U8 (no GPU, no model):  node dev/upscale/fake-comfy.mjs 8199 2500
//   await m.phase3({ comfy: "http://127.0.0.1:8199" })   -> U1 discard, U2 replace, U3 duplicate record, U8 run dropped mid-way;
//                                                          leaves U3/U4/U5/U6/U7/E for the sweep
//   (reload the page)
//   await m.phase4()                                      -> the sweep empties U3 (record gone now) and U6, keeps U4 (another
//                                                          world's marker), U5 (no marker), U7 (owned item's record), E (current)
const MID = "moinens-ai-gen";
const SCENE3 = "AIGEN Disk Test 3";

async function testImage() {
  const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
  const c = new OffscreenCanvas(1460, 980), g = c.getContext("2d");
  for (let y = 0; y < 980; y += 20) for (let x = 0; x < 1460; x += 20) { g.fillStyle = `hsl(${(x * 7 + y * 3) % 360} 60% ${40 + ((x + y) % 40)}%)`; g.fillRect(x, y, 20, 20); }
  const blob = await c.convertToBlob({ type: "image/png" });
  return (await saveImageBlobEx(blob, { dir: "ai-image-gen/_tests/disk", name: "disk-test-map", passthrough: true, exactName: true, ifExists: "reuse" })).path;
}

async function job3(U, t, { scale = 2, provider = "" } = {}) {
  const prep = await U.prepareUpscale(t, { provider, opts: { scale, maxEdge: 4096, lock: true, align: false, context: false, hint: "" } });
  if (!prep.plan.ok) throw new Error("plan not ok");
  await U.startJob(prep);
  return U.readState(t);
}

/** One identity tile of the current job saved where runTiles saves it (and marked done in the record). */
async function oneTile(U, t, { record = true } = {}) {
  const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
  const { withTile, TILE_STATUS } = await import("../../scripts/upscale/upscale-core.mjs");
  const st = U.readState(t);
  const tile = U.planOf(st).tiles[0];
  await U.rpc("load", { url: U.fileUrl(st.src) });
  const { send } = await U.rpc("tile", { url: U.fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, R: st.R, context: false });
  const { path } = await saveImageBlobEx(send, { dir: st.dir, name: tile.name, passthrough: true, exactName: true });
  if (record) await U.updateState(t, (s) => withTile(s, tile.idx, TILE_STATUS.done, { path }));
  return st;
}
const marker = async (dir) => { try { const r = await fetch(foundry.utils.getRoute(`${dir}/job.json`), { cache: "no-store" }); return r.ok ? r.json() : `HTTP ${r.status}`; } catch (e) { return String(e); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

export async function phase3({ comfy = "http://127.0.0.1:8199" } = {}) {
  const U = await F();
  const src = await testImage();
  let scene = game.scenes.getName(SCENE3);
  if (!scene) scene = await Scene.create({ name: SCENE3, width: 1460, height: 980, background: { src }, padding: 0 });
  const lvl = scene.levels?.contents?.[0];
  if (lvl && lvl.background?.src !== src) await lvl.update({ "background.src": src });
  const t = U.targetFor(scene);
  const out = { world: game.world.id, dir: U.upscaleDir(t) };
  await U.prepareUpscale(t); await wait(3000);   // the first prepare of this page sweeps once: let it finish first

  // U1: unfinished (1 of n tiles), discarded -> tile emptied at once, marker of this world in the folder
  let st = await job3(U, t); await oneTile(U, t);
  out.U1 = { jobId: st.jobId, marker: await marker(st.dir), before: await sizesIn(st.dir) };
  await U.discardJob(t);
  out.U1.after = await sizesIn(st.dir); out.U1.record = U.readState(t);

  // U2: unfinished, replaced by a new job -> emptied (in the background)
  st = await job3(U, t); await oneTile(U, t);
  out.U2 = { jobId: st.jobId, before: await sizesIn(st.dir) };
  await job3(U, t, { scale: 3 }); await wait(2000);
  out.U2.after = await sizesIn(st.dir);
  await U.discardJob(t);   // that new job has no tiles: nothing to empty

  // U3: unfinished, the SAME record also on another document (a duplicated document) -> discard keeps the tiles
  const actor = await Actor.create({ name: "AIGEN Disk Dup", type: Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? "character" });
  st = await job3(U, t); await oneTile(U, t);
  await actor.setFlag(MID, "upscale", U.readState(t));
  await U.discardJob(t);
  out.U3 = { jobId: st.jobId, dir: st.dir, afterDiscard: await sizesIn(st.dir) };
  await actor.unsetFlag(MID, "upscale");   // now no record: the sweep (phase4) must empty it

  // U4: another world's marker, record dropped the old way -> kept by the sweep
  st = await job3(U, t); await oneTile(U, t);
  {
    const { uploadOrThrow } = await import("../../scripts/save-image.mjs");
    const m = await marker(st.dir);
    await uploadOrThrow(st.dir, new File([JSON.stringify({ ...m, world: "some-other-world" })], "job.json", { type: "application/json" }));
  }
  await scene.unsetFlag(MID, "upscale");
  out.U4 = { jobId: st.jobId, dir: st.dir, marker: await marker(st.dir), files: await sizesIn(st.dir) };

  // U5: a job folder from before D211 (no marker), unfinished, no record -> kept by the sweep
  await job3(U, t);
  {
    const id = foundry.utils.randomID(12), dir = `${U.upscaleDir(t)}/${id}`;
    await U.updateState(t, (s) => ({ ...s, dir, jobId: id }));
    await oneTile(U, t, { record: false });
    await scene.unsetFlag(MID, "upscale");
    out.U5 = { jobId: id, dir, marker: await marker(dir), files: await sizesIn(dir) };
  }

  // U6: marked (this world), unfinished, record dropped the old way (unsetFlag, e.g. the document deleted) -> emptied by the sweep
  st = await job3(U, t); await oneTile(U, t);
  await scene.unsetFlag(MID, "upscale");
  out.U6 = { jobId: st.jobId, dir: st.dir, files: await sizesIn(st.dir) };

  // U7: the record lives on an OWNED item of an actor (worldJobIds must see it) -> kept by the sweep
  st = await job3(U, t); await oneTile(U, t);
  const [owned] = await actor.createEmbeddedDocuments("Item", [{ name: "AIGEN Disk Item", type: Object.keys(CONFIG.Item.dataModels ?? {})[0] ?? "item" }]);
  await owned.setFlag(MID, "upscale", U.readState(t));
  await scene.unsetFlag(MID, "upscale");
  out.U7 = { jobId: st.jobId, dir: st.dir, files: await sizesIn(st.dir), seen: U.worldJobIds().has(st.jobId) };

  // U8 (D215): a Steppe run (stand-in ComfyUI, 2.5 s per tile) dropped while it runs -> the run stops with "abandoned",
  // writes nothing into the next record, and every tile it saved ends up emptied
  const prevUrl = game.settings.get(MID, "comfyUrl");
  await game.settings.set(MID, "comfyUrl", comfy);
  try {
    U.forgetSteppeProbe();
    st = await job3(U, t, { provider: "steppe", scale: 4 });
    out.U8 = { jobId: st.jobId, dir: st.dir, tiles: st.status.length, provider: st.provider };
    const running = U.runTiles(t);
    for (let i = 0; i < 60 && !(U.readState(t)?.status ?? []).includes("d"); i++) await wait(250);
    out.U8.doneBeforeDrop = (U.readState(t)?.status ?? []).filter((x) => x === "d").length;
    // "another window" starts a new job for the same image (replaces the running one)
    const next = await job3(U, t, { scale: 2 });
    const r = await running;
    await wait(1500);
    out.U8.result = { stopped: r.stopped?.code ?? null, message: r.stopped?.message ?? "", ms: r.ms };
    out.U8.files = await sizesIn(st.dir);
    const cur = U.readState(t);
    out.U8.nextRecord = { isNext: cur?.jobId === next.jobId, status: cur?.status, paths: cur?.paths };
    await U.discardJob(t);
  } finally {
    await game.settings.set(MID, "comfyUrl", prevUrl);
  }

  // E: the current job, unfinished, with its record -> kept
  st = await job3(U, t); await oneTile(U, t);
  out.E = { jobId: st.jobId, dir: st.dir, files: await sizesIn(st.dir) };
  sessionStorage.setItem("aigen-tile-cleanup-3", JSON.stringify({ U3: out.U3, U4: out.U4, U5: out.U5, U6: out.U6, U7: out.U7, E: out.E }));
  return out;
}

export async function phase4() {
  const U = await F();
  const prev = JSON.parse(sessionStorage.getItem("aigen-tile-cleanup-3") ?? "null");
  if (!prev) throw new Error("run phase3 first");
  const scene = game.scenes.getName(SCENE3);
  const t = U.targetFor(scene);
  const keys = ["U3", "U4", "U5", "U6", "U7", "E"];
  const before = {}, after = {};
  for (const k of keys) before[k] = await sizesIn(prev[k].dir);
  await U.prepareUpscale(t);
  await wait(6000);
  for (const k of keys) after[k] = await sizesIn(prev[k].dir);
  return { before, after, current: U.readState(t)?.jobId, E: prev.E.jobId };
}

export async function cleanup3() {
  const s = game.scenes.getName(SCENE3);
  if (s) await s.delete();
  const a = game.actors.getName("AIGEN Disk Dup");
  if (a) await a.delete();
  sessionStorage.removeItem("aigen-tile-cleanup-3");
  return "scene and actor deleted";
}
