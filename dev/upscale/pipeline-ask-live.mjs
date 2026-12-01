// Live check of D220-D226 (the character pipeline asks before it replaces an unfinished upscale job with PAID tiles)
// on a LANE server only (world 'invincible', never port 30000). No provider is called: the "paid" old job is an OpenAI
// job whose tiles are the worker's own input tiles (an identity model, as in tile-cleanup-live.mjs), the pipeline's
// Steppe goes to the stand-in ComfyUI:  node dev/upscale/fake-comfy.mjs 8199 500
// In the GM page:  const m = await import("/modules/moinens-ai-gen/dev/upscale/pipeline-ask-live.mjs?v=1");
//   await m.run({ comfy: "http://127.0.0.1:8199" })   -> report of cases A-I;  await m.cleanup()
const MID = "moinens-ai-gen";
const NAME = "AIGEN Pipe Ask";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const sizeOf = async (p) => { const r = await fetch(foundry.utils.getRoute(p), { method: "HEAD", cache: "no-store" }); return Number(r.headers.get("content-length")); };
const listDir = async (dir) => {
  const FP = foundry.applications.apps.FilePicker.implementation;
  try { const r = await FP.browse("data", dir); return (r.files ?? []).map((f) => decodeURIComponent(f)); } catch { return []; }
};
const tileSizes = async (dir) => {
  const out = {};
  for (const f of await listDir(dir)) if (/\/t-\d\d-\d\d\.[a-z]+$/i.test(f)) out[f.split("/").pop()] = await sizeOf(f);
  return out;
};
const callCount = async () => { try { return (await (await import("../../scripts/call-log.mjs")).readLog()).length; } catch { return null; } };
const dialogsOpen = () => [...foundry.applications.instances.values()].filter((a) => a instanceof foundry.applications.api.DialogV2).length;

async function picture(name, w, h, hue) {
  const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
  const c = new OffscreenCanvas(w, h), g = c.getContext("2d");
  for (let y = 0; y < h; y += 16) for (let x = 0; x < w; x += 16) { g.fillStyle = `hsl(${(hue + x + y * 2) % 360} 55% ${35 + ((x + y) % 40)}%)`; g.fillRect(x, y, 16, 16); }
  const blob = await c.convertToBlob({ type: "image/png" });
  return (await saveImageBlobEx(blob, { dir: "ai-image-gen/_tests/pipe-ask", name, passthrough: true, exactName: true, ifExists: "reuse" })).path;
}

/** An OpenAI ("paid") job on the actor's current portrait with `done` identity tiles (spent = 0.04 per tile, as if paid). */
async function paidJob(U, t, { done = 1, steppe = false } = {}) {
  const { saveImageBlobEx } = await import("../../scripts/save-image.mjs");
  const { withTile, TILE_STATUS } = await import("../../scripts/upscale/upscale-core.mjs");
  const prep = await U.prepareUpscale(t, { provider: steppe ? "steppe" : "openai" });
  if (!prep.plan.ok) throw new Error("plan not ok");
  await U.startJob(prep);
  const st = U.readState(t);
  const plan = U.planOf(st);
  await U.rpc("load", { url: U.fileUrl(st.src) });
  for (const tile of plan.tiles.slice(0, done)) {
    const { send } = await U.rpc("tile", { url: U.fileUrl(st.src), rect: { x: tile.x, y: tile.y, w: tile.w, h: tile.h }, R: st.R, context: false });
    const { path } = await saveImageBlobEx(send, { dir: st.dir, name: tile.name, passthrough: true, exactName: true, ifExists: "reuse" });
    await U.updateState(t, (s) => withTile(s, tile.idx, TILE_STATUS.done, { path, cost: steppe ? 0 : 0.04 }));
  }
  return U.readState(t);
}

const ROW = { upscale: true, cutout: false, depth: false, background: false, token: true, bust: false };
const brief = (run) => !run ? "dropped from the list" : Object.fromEntries(run.steps.filter((s) => s.want).map((s) => [s.id, `${s.state}${s.reason ? `:${s.reason}` : ""}`]));
async function until(fn, ms = 30_000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await wait(150); } return false; }

export async function run({ comfy = "http://127.0.0.1:8199" } = {}) {
  const U = await import("../../scripts/upscale/upscale-flow.mjs");
  const R = await import("../../scripts/pipeline/pipeline-run.mjs");
  const { runState } = await import("../../scripts/pipeline/pipeline-core.mjs");
  const prevUrl = game.settings.get(MID, "comfyUrl");
  await game.settings.set(MID, "comfyUrl", comfy);
  U.forgetSteppeProbe();
  const notes = [];
  const hook = Hooks.on("renderNotifications", () => {});
  const origInfo = ui.notifications.info.bind(ui.notifications);
  ui.notifications.info = (m, o) => { notes.push(String(m)); return origInfo(m, o); };
  const out = {};
  try {
    const p1 = await picture("pipe-ask-a", 600, 800, 10), p2 = await picture("pipe-ask-b", 600, 800, 200);
    let actor = game.actors.getName(NAME) ?? await Actor.create({ name: NAME, type: "npc", img: p1 });
    await actor.update({ img: p1 });
    out.applies = R.pipelineApplies(actor);
    const t = U.targetFor(actor, { field: "img" });
    const start = (o = {}) => R.startPipeline({ doc: actor, row: ROW, approved: {}, source: "pick", ...o });

    // A: old paid job (1 of 2 tiles done) on the old portrait; a new portrait is picked (batch pick) -> held, no dialog
    let old = await paidJob(U, t, { done: 1 });
    await actor.update({ img: p2 });
    const d0 = dialogsOpen(), n0 = notes.length;
    let r = await start();
    await until(() => R.getRun(r.id).steps.find((s) => s.id === "upscale").state === "approve");
    await wait(300);
    const app = (await import("../../scripts/pipeline/pipeline-app.mjs")).PipelineApp.open(r.id);
    await until(() => app.rendered, 5000); await wait(300);
    const buttons = [...app.element.querySelectorAll('button[data-action="upAsk"]')].map((b) => `${b.dataset.kind}: ${b.textContent.trim()}`);
    const noteText = app.element.querySelector(".aiimg-pipe-step.is-approve .aiimg-pipe-note")?.textContent ?? "";
    out.A = {
      steps: brief(R.getRun(r.id)), finished: R.getRun(r.id).finished, pracownia: runState(R.getRun(r.id).steps),
      dialogsOpened: dialogsOpen() - d0, notices: notes.slice(n0), buttons, note: noteText,
      oldStill: U.readState(t)?.jobId === old.jobId, oldTiles: await tileSizes(old.dir), img: actor.img === p2
    };
    // B: "skip" -> no upscale, the chain goes on (token), the old job and its tiles stay
    await R.decideUpscale(r.id, "skip");
    await until(() => R.getRun(r.id).finished);
    out.B = { steps: brief(R.getRun(r.id)), finished: R.getRun(r.id).finished, oldStill: U.readState(t)?.jobId === old.jobId, oldTiles: await tileSizes(old.dir), img: actor.img === p2 };
    app.close();

    // C: a newer run of the same actor drops a held one; then "replace" -> new Steppe job, old tiles emptied
    const rOld = await start();
    await until(() => R.getRun(rOld.id).steps.find((s) => s.id === "upscale").state === "approve");
    r = await start();
    await until(() => R.getRun(r.id).steps.find((s) => s.id === "upscale").state === "approve");
    out.C = { olderRun: brief(R.getRun(rOld.id)), olderFinished: R.getRun(rOld.id)?.finished ?? "dropped", newer: brief(R.getRun(r.id)) };
    await R.decideUpscale(r.id, "replace");
    await until(() => R.getRun(r.id).finished, 90_000);
    await wait(2000);
    const now = U.readState(t);
    out.C.after = { steps: brief(R.getRun(r.id)), note: R.getRun(r.id).steps[0].note, newJob: now?.jobId !== old.jobId, provider: now?.provider, oldTiles: await tileSizes(old.dir) };

    // D: same picture, old paid job with ALL tiles done (not stitched) -> "Finish the old job (free)" -> stitched + used, no call
    await actor.update({ img: p1 });
    await actor.unsetFlag(MID, "upscale");
    old = await paidJob(U, t, { done: 2 });
    const calls0 = await callCount();
    r = await start();
    await until(() => R.getRun(r.id).steps.find((s) => s.id === "upscale").state === "approve");
    const askD = { ...R.getRun(r.id).steps[0].ask };
    await R.decideUpscale(r.id, "resume");
    await until(() => R.getRun(r.id).finished, 60_000);
    const stD = U.readState(t);
    out.D = { ask: askD, steps: brief(R.getRun(r.id)), note: R.getRun(r.id).steps[0].note, sameJob: stD?.jobId === old.jobId, applied: stD?.applied, result: stD?.result, imgIsResult: actor.img === stD?.result, calls: [calls0, await callCount()] };

    // E: paid tiles left (1 of 2 done), same picture -> "Finish the old job (~$x)" asks the price in a dialog; "No" keeps it held
    await actor.update({ img: p1 });
    await actor.unsetFlag(MID, "upscale");
    old = await paidJob(U, t, { done: 1 });
    r = await start();
    await until(() => R.getRun(r.id).steps.find((s) => s.id === "upscale").state === "approve");
    const askE = { ...R.getRun(r.id).steps[0].ask };
    const pending = R.decideUpscale(r.id, "resume");
    await until(() => dialogsOpen() > 0, 5000);
    const dlg = [...foundry.applications.instances.values()].find((a) => a instanceof foundry.applications.api.DialogV2);
    const dlgText = dlg?.element?.querySelector(".window-content")?.textContent?.trim() ?? "";
    dlg?.element?.querySelector('button[data-action="no"]')?.click();
    await pending;
    out.E = { ask: askE, dialog: dlgText, afterNo: brief(R.getRun(r.id)), stillOld: U.readState(t)?.jobId === old.jobId, oldTiles: await tileSizes(old.dir) };
    // F: cancel a held run -> skipped, finished, old job untouched
    R.cancelRun(r.id);
    out.F = { steps: brief(R.getRun(r.id)), finished: R.getRun(r.id).finished, pracownia: runState(R.getRun(r.id).steps), stillOld: U.readState(t)?.jobId === old.jobId };

    // G: old job without paid tiles (Steppe, 1 tile done) -> replaced as before, no question
    await actor.unsetFlag(MID, "upscale");
    await actor.update({ img: p1 });
    old = await paidJob(U, t, { done: 1, steppe: true });
    await actor.update({ img: p2 });
    const n1 = notes.length;
    r = await start();
    await until(() => R.getRun(r.id).finished, 90_000);
    await wait(2000);
    out.G = { steps: brief(R.getRun(r.id)), notices: notes.slice(n1).filter((m) => /decision|decyzj/i.test(m)), replaced: U.readState(t)?.jobId !== old.jobId, oldTiles: await tileSizes(old.dir) };
  } finally {
    ui.notifications.info = origInfo;
    Hooks.off("renderNotifications", hook);
    await game.settings.set(MID, "comfyUrl", prevUrl);
    U.forgetSteppeProbe();
  }
  return out;
}

export async function cleanup() {
  const a = game.actors.getName(NAME);
  if (a) await a.delete();
  return "actor deleted";
}
