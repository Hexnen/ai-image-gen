// 2026-12-01 Steppe live check on a lane (never port 30000): GM "claude" in one private headless browser.
//   node dev/upscale/steppe-live.mjs <outDir> [--port 30020]
// The lane must be up and held (dev-shared/harness/lane-prep.ps1 up -agent steppe -lane 20 -aigen <tree>); ComfyUI on 127.0.0.1:8188
// with --enable-cors-header. OFFLINE for providers: a fetch / XHR guard refuses OpenAI / Google / OpenRouter / Anthropic before any
// page script (only ComfyUI on loopback is reached). The lane world is test-only; the checks create their own actors / scene.
//   L1  Upscale window on an actor portrait: engine select -> "Steppe", start, tiles, stitch, "Użyj tego obrazu", "Przywróć oryginał"
//       (+ frame rate of the page during the run)
//   L2  a scene map (level background) through the same flow functions with provider "steppe": use, then restore
//   L3  character pipeline: upscale + token only: the portrait becomes the upscale, the token is cut from it
//   L4  ComfyUI not answering (address setting pointed at a closed port): the pipeline skips "upscale" (steppeDown), the token still runs
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../../../..");
const fileUrl = (p) => `file:///${p.replace(/\\/g, "/")}`;
const { connectBrowser, Page, newContext, sleep } = await import(fileUrl(path.join(DATA, "dev-shared/harness/lib/cdp.mjs")));
const args = process.argv.slice(2);
const outDir = args.find((a) => !a.startsWith("--"));
const port = Number(args[args.indexOf("--port") + 1] || 30020);
if (!outDir || port === 30000) { console.error("usage: node dev/upscale/steppe-live.mjs <outDir> [--port 30020] (never 30000)"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const ORIGIN = `http://127.0.0.21:${port}`;
const M = "/modules/moinens-ai-gen/scripts";

const GUARD = `(() => {
  const bad = /(^|\\.)(openai\\.com|googleapis\\.com|openrouter\\.ai|anthropic\\.com)$/i;
  globalThis.__guardHits = [];
  const host = (u) => { try { return new URL(u, location.href).hostname; } catch { return ""; } };
  const f = globalThis.fetch;
  globalThis.fetch = function (u, o) { const h = host(typeof u === "string" ? u : u?.url); if (bad.test(h)) { __guardHits.push(h); return Promise.reject(new TypeError("guard: " + h)); } return f.call(this, u, o); };
  const op = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { const h = host(u); if (bad.test(h)) { __guardHits.push(h); throw new TypeError("guard: " + h); } return op.call(this, m, u, ...r); };
})();`;

const CHROME = path.join(DATA, "modules/moinen-maps/dev/tools/chrome.mjs");
const ch = spawn(process.execPath, [CHROME, "--port", "0", "--chrome", "chs", "--w", "1600", "--h", "900"], { stdio: ["ignore", "pipe", "inherit"] });
const cport = await new Promise((res, rej) => { let buf = ""; ch.stdout.on("data", (d) => { buf += d; const m = buf.match(/\{[^}]*"port":(\d+)/); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error("browser start timeout")), 60000); });
const b = await connectBrowser(cport);
const ctx = await newContext(b);
const probe = new Page(b, ctx, "probe"); await probe.open(`${ORIGIN}/join`);
let users = [];
for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
await probe.close();
const gmId = users.find(([, n]) => n === "claude")?.[0];
const gm = new Page(b, ctx, "gm"); gm.preloadSrc = GUARD; await gm.open(); await gm.join(ORIGIN, gmId);
for (let i = 0; i < 60 && !(await gm.ev("return !!game.modules.get('moinens-ai-gen')?.api", 5000).catch(() => false)); i++) await sleep(250);
await gm.s("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });

const report = { origin: ORIGIN, checks: {} };
const step = async (id, fn) => {
  const t0 = Date.now();
  try { report.checks[id] = { ok: true, ...(await fn()), s: Math.round((Date.now() - t0) / 100) / 10 }; }
  catch (e) { report.checks[id] = { ok: false, error: String(e?.message ?? e).slice(0, 600), s: Math.round((Date.now() - t0) / 100) / 10 }; }
  console.log(id, JSON.stringify(report.checks[id]));
};

// test fixtures in the LANE's Data: the portrait and a 1080x1920 map (removed again at the end)
const FIX = "ai-image-gen/_steppe-live";
// the server may store an upload under another name (this lane turns PNG uploads into .webp): use the returned paths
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

// frame-rate probe: rAF frames per second, sampled every second into window.__fps
await gm.ev(`window.__fps = []; let n = 0, t = performance.now(); const loop = () => { n++; const now = performance.now(); if (now - t >= 1000) { __fps.push({ at: Date.now(), fps: Math.round(n * 1000 / (now - t)) }); n = 0; t = now; } requestAnimationFrame(loop); }; requestAnimationFrame(loop); return 1;`);
await sleep(5000);

await step("L1-window-portrait", async () => {
  const r = await gm.ev(`
    const a = await Actor.create({ name: "Steppe L1", type: game.system.documentTypes?.Actor?.[0] ?? Object.keys(CONFIG.Actor.dataModels ?? {})[0] ?? "character", img: "${PORTRAIT}" });
    window.__L1 = a;
    const { UpscaleApp } = await import("${M}/upscale/upscale-app.mjs");
    const app = UpscaleApp.open({ doc: a, field: "img" });
    for (let i = 0; i < 80 && !app.prep; i++) await new Promise((r) => setTimeout(r, 250));
    const sel = app.element.querySelector("select[name=engine]");
    const options = [...sel.options].map((o) => o.value + "=" + o.textContent.trim());
    sel.value = "steppe"; sel.dispatchEvent(new Event("change", { bubbles: true }));
    for (let i = 0; i < 80 && app.prep?.cfg?.provider !== "steppe"; i++) await new Promise((r) => setTimeout(r, 250));
    await new Promise((r) => setTimeout(r, 500));
    window.__L1app = app;
    return { actor: a.uuid, options, provider: app.prep?.cfg?.provider, tiles: app.prep?.plan?.tiles?.length, passes: app.prep?.plan?.passes, steppe: app.prep?.steppe,
      estimate: app.element.querySelector("[data-role=estimate]")?.textContent ?? "", startDisabled: app.element.querySelector("button[type=submit]")?.disabled };`, 60000);
  await gm.shot(path.join(outDir, "L1-window-before.png"));
  const fps0 = await gm.ev("return __fps.slice(-5).map((x) => x.fps)");
  const t0 = Date.now();
  await gm.ev(`window.__L1app.element.querySelector("button[type=submit]").click(); return 1;`);
  let done = null;
  for (let i = 0; i < 240; i++) {
    await sleep(1000);
    if (i === 6) await gm.shot(path.join(outDir, "L1-window-running.png"));
    done = await gm.ev(`const st = window.__L1.getFlag("moinens-ai-gen", "upscale"); return st?.result ? { result: st.result, status: st.status, busy: window.__L1app.busy } : null;`);
    if (done && !done.busy) break;
  }
  const fpsRun = await gm.ev(`return __fps.filter((x) => x.at >= ${t0}).map((x) => x.fps)`);
  await gm.shot(path.join(outDir, "L1-window-done.png"));
  const used = await gm.ev(`const app = window.__L1app; app.element.querySelector("[data-action=useResult]")?.click();
    for (let i = 0; i < 40 && !window.__L1.getFlag("moinens-ai-gen", "upscale")?.applied; i++) await new Promise((r) => setTimeout(r, 250));
    const img = window.__L1.img;
    const im = await new Promise((res) => { const x = new Image(); x.onload = () => res(x.naturalWidth + "x" + x.naturalHeight); x.onerror = () => res("?"); x.src = "/" + img; });
    return { img, size: im };`, 60000);
  await sleep(800);
  await gm.shot(path.join(outDir, "L1-window-used.png"));
  const restored = await gm.ev(`window.__L1app.element.querySelector("[data-action=restore]")?.click();
    for (let i = 0; i < 40 && window.__L1.getFlag("moinens-ai-gen", "upscale")?.applied; i++) await new Promise((r) => setTimeout(r, 250));
    await window.__L1app.close(); return window.__L1.img;`, 60000);
  return { ...r, runS: Math.round((Date.now() - t0) / 100) / 10, result: done?.result, tileStatus: done?.status?.join(""), used, restored, fpsBefore: fps0, fpsDuringRun: fpsRun };
});

await step("L2-scene-map", async () => gm.ev(`
  const s = await Scene.create({ name: "Steppe L2", width: 1080, height: 1920, grid: { size: 100 }, background: { src: "${MAP}" } });
  const lvl = s.levels?.contents?.[0];
  if (lvl && lvl.background?.src !== "${MAP}") await lvl.update({ "background.src": "${MAP}" });
  const U = await import("${M}/upscale/upscale-flow.mjs");
  const t = U.targetFor(s);
  const before = U.sourceOf(t);
  const prep = await U.prepareUpscale(t, { provider: "steppe" });
  await U.startJob(prep);
  const t0 = performance.now();
  const r = await U.runTiles(t, {});
  const tilesMs = performance.now() - t0;
  const out = await U.stitchJob(t);
  await U.useResult(t);
  const after = U.sourceOf(t);
  const dims = { w: s.width, h: s.height, grid: s.grid.size };
  await U.restoreOriginal(t);
  const back = U.sourceOf(t);
  return { before, grid: prep.plan.cols.length + "x" + prep.plan.rows.length, passes: prep.plan.passes, stopped: r.stopped?.message ?? null, tileMs: r.ms, tilesS: Math.round(tilesMs / 100) / 10,
    out: out.width + "x" + out.height, stitchMs: out.ms.total, after, sceneAfter: dims, restored: back, sceneUnchanged: s.width === 1080 && s.height === 1920 && s.grid.size === 100 };`, 15 * 60 * 1000));

const runPipe = (name, row) => gm.ev(`
  const a = await Actor.create({ name: ${JSON.stringify(name)}, type: window.__L1.type, img: "${PORTRAIT}" });
  const P = await import("${M}/pipeline/pipeline-run.mjs");
  const run = await P.startPipeline({ doc: a, row: ${JSON.stringify(row)}, source: "use" });
  if (!run) return { started: false };
  for (let i = 0; i < 600 && !run.finished; i++) await new Promise((r) => setTimeout(r, 500));
  const tok = a.prototypeToken.texture.src;
  const size = (p) => new Promise((res) => { const x = new Image(); x.onload = () => res(x.naturalWidth + "x" + x.naturalHeight); x.onerror = () => res("?"); x.src = "/" + p; });
  return { started: true, finished: run.finished, steps: run.steps.filter((s) => s.want).map((s) => ({ id: s.id, state: s.state, reason: s.reason, note: s.note, ms: s.ms, tech: s.tech })),
    img: a.img, imgSize: await size(a.img), token: tok, tokenSize: await size(tok), upscaleFlag: !!a.getFlag("moinens-ai-gen", "upscale")?.applied };`, 15 * 60 * 1000);
const ROW = { upscale: true, cutout: false, depth: false, background: false, token: true, bust: false };

await step("L3-pipeline-upscale-token", async () => {
  return runPipe("Steppe L3", ROW);
});
await gm.ev(`const P = await import("${M}/pipeline/pipeline-run.mjs"); const run = P.listRuns().at(-1); if (run) (await import("${M}/pipeline/pipeline-app.mjs")).PipelineApp.open(run.id); await new Promise((r) => setTimeout(r, 1200)); return 1;`).catch(() => {});
await gm.shot(path.join(outDir, "L3-pipeline-window.png"));

await step("L4-pipeline-comfy-down", async () => {
  await gm.ev(`await game.settings.set("moinens-ai-gen", "comfyUrl", "http://127.0.0.1:8199"); return 1;`);
  try { return await runPipe("Steppe L4", ROW); }
  finally { await gm.ev(`await game.settings.set("moinens-ai-gen", "comfyUrl", "http://127.0.0.1:8188"); return 1;`); }
});

await step("L5-config-tab", async () => gm.ev(`
  const { ImageConfigApp } = await import("${M}/config-app.mjs");
  const key = (await import("${M}/image-types.mjs")).resolveTypeKey(window.__L1);
  const app = ImageConfigApp.open({ typeKey: key });
  await new Promise((r) => setTimeout(r, 1500));
  app.activeTab = "upscale"; app.draft = { ...(app.draft ?? {}), upscale: { ...(app.draft?.upscale ?? {}), provider: "steppe" } }; await app.render();
  await new Promise((r) => setTimeout(r, 2500)); await app.render(); await new Promise((r) => setTimeout(r, 800));
  window.__cfgApp = app;
  const panel = app.element.querySelector("#aiimg-panel-upscale");
  return { key, hff: !!panel?.querySelector("[name='upscale.hff']"), comfy: panel?.querySelector("[name='steppe.comfyUrl']")?.value, status: panel?.querySelector("[role=status]")?.textContent?.trim(),
    prompt: !!panel?.querySelector("[name='upscale.prompt']"), pipelineRow: !!app.element.querySelector("input[name='pipeline.upscale']") };`, 60000));
await gm.shot(path.join(outDir, "L5-config-upscale-tab.png"));
await gm.ev(`window.__cfgApp.activeTab = "pipeline"; await window.__cfgApp.render(); await new Promise((r) => setTimeout(r, 1500)); return 1;`).catch(() => {});
await gm.shot(path.join(outDir, "L5-config-pipeline-tab.png"));
await gm.ev(`await window.__cfgApp.close({ submit: false }).catch?.(() => {}); return 1;`).catch(() => {});

report.guardHits = await gm.ev("return globalThis.__guardHits ?? []").catch(() => null);
report.errors = gm.console.filter((c) => c.level === "exception").slice(0, 10);
fs.writeFileSync(path.join(outDir, "live-report.json"), JSON.stringify(report, null, 1));
// leave the lane tidy: the docs (world is restored by lane-prep down anyway) and the fixture / result files stay in the lane's Data only
try { ch.kill("SIGINT"); } catch { /* gone */ }
await sleep(2000);
process.exit(0);
