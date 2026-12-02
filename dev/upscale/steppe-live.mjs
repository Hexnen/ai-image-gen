// Steppe IN THE BROWSER (P21) live check on a lane (never port 30000): GM "claude" in one private headless Chrome with WebGPU
// on the real GPU, plus a VRAM trace (nvidia-smi every 200 ms).
//   STEPPE_IN=<folder with map1080.png> node dev/upscale/steppe-live.mjs <outDir> [--port 30020]
// The lane must be up and held (dev-shared/harness/lane-prep.ps1 up -agent <name> -lane 20 -aigen <live tree>) and the model
// export must be in the LANE's Data/ai-image-gen/_models/steppe (assets.json source; e.g. a junction to the main Data copy).
// OFFLINE for providers: a fetch / XHR guard refuses OpenAI / Google / OpenRouter / Anthropic / Hugging Face before any page
// script. Nothing talks to ComfyUI any more. The lane world is test-only; the checks create their own actors / scene.
//   L0  readiness (WebGPU, model in the asset store) and the Upscale tab of the type editor (no ComfyUI address any more)
//   L1  Upscale window on an actor portrait: engine "Steppe", start, tiles, stitch, "Użyj tego obrazu", "Przywróć oryginał"
//       (+ page frame rate and the card's VRAM during the run; the first run reads the model from the server into the cache)
//   L2  a scene map 1080x1920 ×2 through the flow functions: use, then restore; scene size and grid unchanged
//   L3  cancel mid-run (×4 map): run stops, the job keeps its finished tiles, a resume finishes only the rest, stitch
//   L4  character pipeline: upscale + token: the portrait becomes the upscale, the token is cut from it
// Note: this headless Chrome draws ~1 frame per second, so the frame-rate numbers say nothing about a real GM screen.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../../../..");
const fileUrl = (p) => `file:///${p.replace(/\\/g, "/")}`;
const { connectBrowser, Page, sleep } = await import(fileUrl(path.join(DATA, "dev-shared/harness/lib/cdp.mjs")));
const args = process.argv.slice(2);
const outDir = args.find((a) => !a.startsWith("--") && !/^\d+$/.test(a));
const port = Number(args[args.indexOf("--port") + 1] || 30020);
if (!outDir || port === 30000) { console.error("usage: node dev/upscale/steppe-live.mjs <outDir> [--port 30020] (never 30000)"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const ORIGIN = `http://127.0.0.21:${port}`;
const M = "/modules/moinens-ai-gen/scripts";

const GUARD = `(() => {
  const bad = /(^|\\.)(openai\\.com|googleapis\\.com|openrouter\\.ai|anthropic\\.com|huggingface\\.co|hf\\.co)$/i;
  globalThis.__guardHits = [];
  const host = (u) => { try { return new URL(u, location.href).hostname; } catch { return ""; } };
  const f = globalThis.fetch;
  globalThis.fetch = function (u, o) { const h = host(typeof u === "string" ? u : u?.url); if (bad.test(h)) { __guardHits.push(h); return Promise.reject(new TypeError("guard: " + h)); } return f.call(this, u, o); };
  const op = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { const h = host(u); if (bad.test(h)) { __guardHits.push(h); throw new TypeError("guard: " + h); } return op.call(this, m, u, ...r); };
})();`;

// VRAM of the whole card, every 200 ms
const vram = [];
const smi = spawn("nvidia-smi", ["--query-gpu=memory.used", "--format=csv,noheader,nounits", "-lms", "200"], { stdio: ["ignore", "pipe", "ignore"] });
smi.stdout.on("data", (d) => { for (const l of String(d).split(/\r?\n/)) { const m = Number(l); if (Number.isFinite(m) && l.trim()) vram.push({ t: Date.now(), m }); } });
const vramPeak = (t0, t1 = Date.now()) => Math.max(0, ...vram.filter((x) => x.t >= t0 && x.t <= t1).map((x) => x.m));
const vramAt = () => vram.at(-1)?.m ?? 0;

const CHROME = path.join(DATA, "modules/moinen-maps/dev/tools/chrome.mjs");
const ch = spawn(process.execPath, [CHROME, "--port", "0", "--chrome", "chrome", "--w", "1600", "--h", "900",
  "--flags", "--enable-unsafe-webgpu --ignore-gpu-blocklist --enable-gpu --use-angle=d3d11"], { stdio: ["ignore", "pipe", "inherit"] });
const cport = await new Promise((res, rej) => { let buf = ""; ch.stdout.on("data", (d) => { buf += d; const m = buf.match(/\{[^}]*"port":(\d+)/); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error("browser start timeout")), 60000); });
const b = await connectBrowser(cport);
// the default browser context (a new one cannot open a tab in this Chrome's headless mode; the profile is a temp one anyway)
const probe = new Page(b, undefined, "probe"); await probe.open(`${ORIGIN}/join`);
let users = [];
for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
await probe.close();
const gmId = users.find(([, n]) => n === "claude")?.[0];
const gm = new Page(b, undefined, "gm"); gm.preloadSrc = GUARD; await gm.open(); await gm.join(ORIGIN, gmId);
for (let i = 0; i < 60 && !(await gm.ev("return !!game.modules.get('moinens-ai-gen')?.api", 5000).catch(() => false)); i++) await sleep(250);
await gm.s("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });

const report = { origin: ORIGIN, vramBaseMB: vramAt(), checks: {} };
// STEPS=L1,L2 runs only those checks (L0 always runs: L1 and L4 use its actor)
const ONLY = (process.env.STEPS ?? "").split(",").filter(Boolean);
const step = async (id, fn) => {
  if (ONLY.length && !id.startsWith("L0") && !ONLY.some((x) => id.startsWith(x))) return;
  const t0 = Date.now();
  try { report.checks[id] = { ok: true, ...(await fn()), s: Math.round((Date.now() - t0) / 100) / 10 }; }
  catch (e) { report.checks[id] = { ok: false, error: String(e?.message ?? e).slice(0, 600), s: Math.round((Date.now() - t0) / 100) / 10 }; }
  report.checks[id].vramPeakMB = vramPeak(t0);
  console.log(id, JSON.stringify(report.checks[id]));
};

// fixtures in the LANE's Data: a portrait and a 1080x1920 map
const FIX = "ai-image-gen/_steppe-live";
const PORTRAIT = await gm.ev(`
  const FP = foundry.applications.apps.FilePicker.implementation;
  try { await FP.createDirectory("data", "ai-image-gen"); } catch {}
  try { await FP.createDirectory("data", "${FIX}"); } catch {}
  const blob = await (await fetch("/worlds/invincible/portraits/szara-wampirzyca.png")).blob();
  const up = await FP.upload("data", "${FIX}", new File([blob], "portrait.png", { type: "image/png" }), {}, { notify: false });
  return up?.path ?? "${FIX}/portrait.png";`, 120000);
const mapB64 = fs.readFileSync(path.join(process.env.STEPPE_IN ?? "", "map1080.png")).toString("base64");
const MAP = await gm.ev(`const bin = Uint8Array.from(atob(${JSON.stringify(mapB64)}), (c) => c.charCodeAt(0));
  const up = await foundry.applications.apps.FilePicker.implementation.upload("data", "${FIX}", new File([bin], "map1080.png", { type: "image/png" }), {}, { notify: false });
  return up?.path ?? "${FIX}/map1080.png";`, 120000);
console.log("fixtures", PORTRAIT, MAP);

await gm.ev(`window.__fps = []; let n = 0, t = performance.now(); const loop = () => { n++; const now = performance.now(); if (now - t >= 1000) { __fps.push({ at: Date.now(), fps: Math.round(n * 1000 / (now - t)) }); n = 0; t = now; } requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1;`);
await sleep(4000);

await step("L0-readiness-and-tab", async () => gm.ev(`
  const U = await import("${M}/upscale/upscale-flow.mjs");
  const ready = await U.steppeReady({ fresh: true });
  const pipeReady = await U.steppeReady({ fresh: true, noDownload: true });
  const a = await Actor.create({ name: "Steppe L0", type: game.system.documentTypes?.Actor?.[0] ?? Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? "character", img: "${PORTRAIT}" });
  window.__L0 = a;
  const { ImageConfigApp } = await import("${M}/config-app.mjs");
  const key = (await import("${M}/image-types.mjs")).resolveTypeKey(a);
  const app = ImageConfigApp.open({ typeKey: key });
  await new Promise((r) => setTimeout(r, 1500));
  app.activeTab = "upscale"; app.draft = { ...(app.draft ?? {}), upscale: { ...(app.draft?.upscale ?? {}), provider: "steppe" } }; await app.render();
  await new Promise((r) => setTimeout(r, 2000)); await app.render(); await new Promise((r) => setTimeout(r, 800));
  window.__cfgApp = app;
  const panel = app.element.querySelector("#aiimg-panel-upscale");
  const depthEngines = [...app.element.querySelectorAll("input[name='depth.engine']")].map((x) => x.value);
  return { ready, pipeReady, hasComfySetting: game.settings.settings.has("moinens-ai-gen.comfyUrl"), hff: !!panel?.querySelector("[name='upscale.hff']"),
    comfyField: !!app.element.querySelector("[name='steppe.comfyUrl'], [name='depth.comfyUrl']"), status: panel?.querySelector("[role=status]")?.textContent?.trim(),
    depthEngines, providers: [...(panel?.querySelectorAll("[name='upscale.provider'] option") ?? [])].map((o) => o.textContent.trim()) };`, 60000));
await gm.shot(path.join(outDir, "L0-config-upscale-tab.png"));
await gm.ev(`await window.__cfgApp.close({ submit: false }).catch?.(() => {}); return 1;`).catch(() => {});

await step("L1-window-portrait", async () => {
  const r = await gm.ev(`
    const a = window.__L0;
    const { UpscaleApp } = await import("${M}/upscale/upscale-app.mjs");
    const app = UpscaleApp.open({ doc: a, field: "img" });
    for (let i = 0; i < 80 && !app.prep; i++) await new Promise((r) => setTimeout(r, 250));
    const sel = app.element.querySelector("select[name=engine]");
    const options = [...sel.options].map((o) => o.value + "=" + o.textContent.trim());
    sel.value = "steppe"; sel.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 80 && app.prep?.cfg?.provider !== "steppe"; i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 800));
    window.__L1app = app;
    return { options, provider: app.prep?.cfg?.provider, tiles: app.prep?.plan?.tiles?.length, T: app.prep?.plan?.T, passes: app.prep?.plan?.passes, steppe: app.prep?.steppe,
      estimate: app.element.querySelector("[data-role=estimate]")?.textContent ?? "", startDisabled: app.element.querySelector("button[type=submit]")?.disabled };`, 60000);
  await gm.shot(path.join(outDir, "L1-window-before.png"));
  const fps0 = await gm.ev("return __fps.slice(-5).map((x) => x.fps)");
  const t0 = Date.now();
  await gm.ev(`window.__L1app.element.querySelector("button[type=submit]").click(); return 1;`);
  let done = null, shots = 0;
  for (let i = 0; i < 600; i++) {
    await sleep(1000);
    if (i === 2 || i === 8) await gm.shot(path.join(outDir, `L1-window-running-${++shots}.png`));
    done = await gm.ev(`const st = window.__L0.getFlag("moinens-ai-gen", "upscale"); return st?.result ? { result: st.result, status: st.status, busy: window.__L1app.busy, error: window.__L1app.error } : { busy: window.__L1app.busy, error: window.__L1app.error };`);
    if (done?.result && !done.busy) break;
    if (!done?.busy && done?.error) break;
  }
  const runS = Math.round((Date.now() - t0) / 100) / 10;
  const fpsRun = await gm.ev(`return __fps.filter((x) => x.at >= ${t0}).map((x) => x.fps)`);
  await gm.shot(path.join(outDir, "L1-window-done.png"));
  const used = await gm.ev(`const app = window.__L1app; app.element.querySelector("[data-action=useResult]")?.click();
    for (let i = 0; i < 40 && !window.__L0.getFlag("moinens-ai-gen", "upscale")?.applied; i++) await new Promise((r) => setTimeout(r, 250));
    const img = window.__L0.img;
    const im = await new Promise((res) => { const x = new Image(); x.onload = () => res(x.naturalWidth + "x" + x.naturalHeight); x.onerror = () => res("?"); x.src = "/" + img; });
    return { img, size: im };`, 60000);
  await sleep(800);
  await gm.shot(path.join(outDir, "L1-window-used.png"));
  const restored = await gm.ev(`window.__L1app.element.querySelector("[data-action=restore]")?.click();
    for (let i = 0; i < 40 && window.__L0.getFlag("moinens-ai-gen", "upscale")?.applied; i++) await new Promise((r) => setTimeout(r, 250));
    await window.__L1app.close(); return window.__L0.img;`, 60000);
  const vramAfter = vramAt();
  return { ...r, runS, result: done?.result, error: done?.error, tileStatus: done?.status?.join(""), used, restored, fpsBefore: fps0, fpsDuringRun: fpsRun, vramAfterRunMB: vramAfter };
});

await step("L2-scene-map-x2", async () => gm.ev(`
  const s = await Scene.create({ name: "Steppe L2", width: 1080, height: 1920, grid: { size: 100 }, background: { src: "${MAP}" } });
  const lvl = s.levels?.contents?.[0];
  if (lvl && lvl.background?.src !== "${MAP}") await lvl.update({ "background.src": "${MAP}" });
  window.__L2 = s;
  const U = await import("${M}/upscale/upscale-flow.mjs");
  const t = U.targetFor(s);
  const before = U.sourceOf(t);
  const prep = await U.prepareUpscale(t, { provider: "steppe", opts: { ...U.settingsOf(t), scale: 2, maxEdge: 8192 } });
  await U.startJob(prep);
  const stages = [];
  const t0 = performance.now();
  const r = await U.runTiles(t, { onStage: (x) => stages.push([x, Math.round(performance.now() - t0)]) });
  const tilesMs = performance.now() - t0;
  const out = await U.stitchJob(t);
  await U.useResult(t);
  const after = U.sourceOf(t);
  const dims = { w: s.width, h: s.height, grid: s.grid.size };
  await U.restoreOriginal(t);
  const job = U.readState(t);
  let marker = null;
  try { marker = await (await fetch("/" + job.dir + "/job.json", { cache: "no-store" })).json(); } catch {}
  return { before, grid: prep.plan.cols.length + "x" + prep.plan.rows.length, tiles: prep.plan.tiles.length, passes: prep.plan.passes, stopped: r.stopped?.message ?? null,
    stages, tileMsMean: Math.round(r.ms.reduce((a, b) => a + b, 0) / Math.max(1, r.ms.length)), tileMsFirst: r.ms[0], tilesS: Math.round(tilesMs / 100) / 10,
    out: out.width + "x" + out.height, stitchMs: out.ms.total, after, restored: U.sourceOf(t), sceneUnchanged: dims.w === 1080 && dims.h === 1920 && dims.grid === 100,
    jobMarker: !!marker, tilesCleared: !!job.tilesCleared };`, 20 * 60 * 1000));

await step("L3-cancel-and-resume-x4", async () => gm.ev(`
  const s = await Scene.create({ name: "Steppe L3", width: 1080, height: 1920, grid: { size: 100 }, background: { src: "${MAP}" } });
  const lvl = s.levels?.contents?.[0];
  if (lvl && lvl.background?.src !== "${MAP}") await lvl.update({ "background.src": "${MAP}" });
  const U = await import("${M}/upscale/upscale-flow.mjs");
  const t = U.targetFor(s);
  // a small crop of the scale: ×4 with the longest side capped so the run stays short
  const prep = await U.prepareUpscale(t, { provider: "steppe", opts: { ...U.settingsOf(t), scale: 4, maxEdge: 4096 } });
  await U.startJob(prep);
  const ctl = new AbortController();
  let n = 0;
  const r1 = await U.runTiles(t, { signal: ctl.signal, onProgress: (st, idx) => { if (idx != null && ++n >= 3) ctl.abort(); } });
  const st1 = U.readState(t);
  const done1 = st1.status.filter((x) => x === "d").length;
  const prep2 = await U.prepareUpscale(t, { provider: "steppe", opts: st1.opts });
  const r2 = await U.runTiles(t, {});
  const st2 = U.readState(t);
  const out = await U.stitchJob(t);
  return { tiles: prep.plan.tiles.length, T: prep.plan.T, passes: prep.plan.passes, cancelled: r1.cancelled, doneAfterCancel: done1, resumable: prep2.resumable,
    resumedTiles: r2.ms.length, complete: st2.status.every((x) => x === "d"), stopped2: r2.stopped?.message ?? null, out: out.width + "x" + out.height };`, 20 * 60 * 1000));

await step("L4-pipeline-upscale-token", async () => gm.ev(`
  const a = await Actor.create({ name: "Steppe L4", type: window.__L0.type, img: "${PORTRAIT}" });
  const P = await import("${M}/pipeline/pipeline-run.mjs");
  const run = await P.startPipeline({ doc: a, row: { upscale: true, cutout: false, depth: false, background: false, token: true, bust: false }, source: "use" });
  if (!run) return { started: false };
  for (let i = 0; i < 1200 && !run.finished; i++) await new Promise((r) => setTimeout(r, 500));
  const tok = a.prototypeToken.texture.src;
  const size = (p) => new Promise((res) => { const x = new Image(); x.onload = () => res(x.naturalWidth + "x" + x.naturalHeight); x.onerror = () => res("?"); x.src = "/" + p; });
  return { started: true, finished: run.finished, steps: run.steps.filter((s) => s.want).map((s) => ({ id: s.id, state: s.state, reason: s.reason, note: s.note, ms: s.ms, tech: s.tech })),
    img: a.img, imgSize: await size(a.img), token: tok, tokenSize: await size(tok), upscaleFlag: !!a.getFlag("moinens-ai-gen", "upscale")?.applied };`, 20 * 60 * 1000));
await gm.ev(`const P = await import("${M}/pipeline/pipeline-run.mjs"); const run = P.listRuns().at(-1); if (run) (await import("${M}/pipeline/pipeline-app.mjs")).PipelineApp.open(run.id); await new Promise((r) => setTimeout(r, 1200)); return 1;`).catch(() => {});
await gm.shot(path.join(outDir, "L4-pipeline-window.png"));

report.vramEndMB = vramAt();
report.guardHits = await gm.ev("return globalThis.__guardHits ?? []").catch(() => null);
report.errors = gm.console.filter((c) => c.level === "exception" || c.level === "error").slice(0, 15);
fs.writeFileSync(path.join(outDir, "live-report.json"), JSON.stringify(report, null, 1));
smi.kill();
try { ch.kill("SIGINT"); } catch { /* gone */ }
await sleep(2500);
process.exit(0);
