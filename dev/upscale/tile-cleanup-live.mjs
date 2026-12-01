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
