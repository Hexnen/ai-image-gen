// 2026-12-01 Steppe end-to-end outside Foundry: the module's OWN browser code path (upscale-core plan with engine
// "steppe" -> upscale-worker "tile" with 16 px padding -> steppe.mjs client -> the real ComfyUI -> upscale-worker "stitch"
// with padCrop, alignment, colour lock, overlap blending, WebP) in a private headless Chrome, plus a load trace:
// nvidia-smi (VRAM used, GPU utilisation) every 200 ms and the ComfyUI python process's working set every ~250 ms.
// Only the Foundry parts (flags, FilePicker saves, the windows) are left out; the lane check covers those.
//   node dev/upscale/steppe-e2e.mjs <inDir> <outDir> [case ...]
// Cases (files in <inDir>): portrait.png ×2 / ×4, map1080.png ×2 / ×4, map2160.png ×2. Needs ComfyUI on 127.0.0.1:8188 started
// with --enable-cors-header. No paid calls, nothing downloaded.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../../../..");
const { connectBrowser, Page, newContext, sleep } = await import(path.join(DATA, "dev-shared/harness/lib/cdp.mjs").replace(/\\/g, "/").replace(/^([A-Z]):/, "file:///$1:"));
const [inDir, outDir, ...only] = process.argv.slice(2);
if (!inDir || !outDir) { console.error("usage: node dev/upscale/steppe-e2e.mjs <inDir> <outDir> [case ...]"); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });
const COMFY = "http://127.0.0.1:8188";
const CASES = [
  { id: "portrait_x2", file: "portrait.png", scale: 2, maxEdge: 4096 },
  { id: "portrait_x4", file: "portrait.png", scale: 4, maxEdge: 8192 },
  { id: "map1080_x2", file: "map1080.png", scale: 2, maxEdge: 8192 },
  { id: "map1080_x4", file: "map1080.png", scale: 4, maxEdge: 8192 },
  { id: "map2160_x2", file: "map2160.png", scale: 2, maxEdge: 8192 }
].filter((c) => !only.length || only.includes(c.id));

// ---- static server: /data/* = Foundry Data (module scripts), /in/* = inputs, POST /save/<name> = result file
const TYPES = { ".mjs": "text/javascript", ".js": "text/javascript", ".png": "image/png", ".webp": "image/webp", ".html": "text/html", ".json": "application/json" };
const PAGE = "<!doctype html><meta charset=utf-8><title>steppe e2e</title><body>steppe e2e</body>";
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "POST" && u.pathname.startsWith("/save/")) {
    const name = path.basename(decodeURIComponent(u.pathname.slice(6)));
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { fs.writeFileSync(path.join(outDir, name), Buffer.concat(chunks)); res.end("ok"); });
    return;
  }
  if (u.pathname === "/" || u.pathname === "/e2e.html") { res.setHeader("Content-Type", "text/html"); res.end(PAGE); return; }
  const root = u.pathname.startsWith("/data/") ? DATA : u.pathname.startsWith("/in/") ? inDir : null;
  const rel = decodeURIComponent(u.pathname.replace(/^\/(data|in)\//, ""));
  const file = root && path.resolve(root, rel);
  if (!file || !file.startsWith(path.resolve(root)) || !fs.existsSync(file)) { res.statusCode = 404; res.end(); return; }
  res.setHeader("Content-Type", TYPES[path.extname(file)] ?? "application/octet-stream");
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

// ---- load trace
const comfyPid = (() => {
  try { return Number(execSync("netstat -ano", { encoding: "utf8" }).split(/\r?\n/).find((l) => /127\.0\.0\.1:8188\s.*LISTENING/.test(l))?.trim().split(/\s+/).pop()); } catch { return 0; }
})();
function startTrace(file) {
  const gpu = spawn("nvidia-smi", ["--query-gpu=timestamp,memory.used,utilization.gpu", "--format=csv,noheader,nounits", "-lms", "200"], { stdio: ["ignore", "pipe", "ignore"] });
  const g = [];
  gpu.stdout.on("data", (d) => { for (const l of String(d).split(/\r?\n/)) { const [, mem, util] = l.split(",").map((x) => x.trim()); if (mem) g.push({ t: Date.now(), mem: Number(mem), util: Number(util) }); } });
  const ram = spawn("powershell", ["-NoProfile", "-Command", `while ($true) { try { $p = Get-Process -Id ${comfyPid} -ErrorAction Stop; [Console]::Out.WriteLine([math]::Round($p.WorkingSet64/1MB)); [Console]::Out.Flush() } catch { [Console]::Out.WriteLine(-1) }; Start-Sleep -Milliseconds 250 }`], { stdio: ["ignore", "pipe", "ignore"] });
  const r = [];
  ram.stdout.on("data", (d) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) r.push({ t: Date.now(), mb: Number(l) }); });
  return { stop() { gpu.kill(); ram.kill(); fs.writeFileSync(file, JSON.stringify({ gpu: g, ram: r })); return { g, r }; } };
}
const vramNow = () => Number(execSync("nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits", { encoding: "utf8" }).trim());
const ramNow = () => { try { return Math.round(Number(execSync(`powershell -NoProfile -Command "(Get-Process -Id ${comfyPid}).WorkingSet64"`, { encoding: "utf8" }).trim()) / 1048576); } catch { return -1; } };
const post = (p, body) => fetch(`${COMFY}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

// ---- browser
const CHROME = path.join(DATA, "modules/moinen-maps/dev/tools/chrome.mjs");
const ch = spawn(process.execPath, [CHROME, "--port", "0", "--chrome", "chs", "--w", "1280", "--h", "800"], { stdio: ["ignore", "pipe", "inherit"] });
const cport = await new Promise((res, rej) => { let buf = ""; ch.stdout.on("data", (d) => { buf += d; const m = buf.match(/\{[^}]*"port":(\d+)/); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error("browser start timeout")), 60000); });
const b = await connectBrowser(cport);
const page = new Page(b, await newContext(b), "e2e");
await page.open(`${origin}/e2e.html`);
await sleep(500);

// the page side: the same calls upscale-flow.mjs makes (runSteppeTiles + stitchJob), without Foundry
const SETUP = `
const M = "/data/modules/moinens-ai-gen/scripts/upscale/";
const core = await import(M + "upscale-core.mjs"), sc = await import(M + "steppe-core.mjs"), cl = await import(M + "steppe.mjs");
const w = new Worker(M + "upscale-worker.mjs", { type: "module" });
let seq = 0; const wait = new Map();
w.onmessage = (ev) => { const { id, ok, r, error, progress } = ev.data; const x = wait.get(id); if (!x || progress) return; wait.delete(id); ok ? x.res(r) : x.rej(new Error(error)); };
w.onerror = (e) => { for (const x of wait.values()) x.rej(new Error(e.message || "worker failed")); };
const rpc = (op, arg = {}) => new Promise((res, rej) => { const id = ++seq; wait.set(id, { res, rej }); w.postMessage({ id, op, ...arg }); });
window.__e2e = async ({ file, scale, maxEdge, hff, id }) => {
  const url = location.origin + "/in/" + file;
  const t0 = performance.now();
  const dims = await rpc("load", { url });
  const plan = core.planUpscale({ srcW: dims.w, srcH: dims.h, R: core.requestEdge(sc.STEPPE), opts: { scale, maxEdge }, engine: sc.STEPPE });
  const urls = [], tileMs = [];
  for (const t of plan.tiles) {
    const { send } = await rpc("tile", { url, rect: { x: t.x, y: t.y, w: t.w, h: t.h }, pad: sc.STEPPE_PAD });
    const r = await cl.steppeUpscale(send, { url: "${COMFY}", passes: plan.passes, hff, seed: t.idx + 1, name: "e2e.png", clientId: "e2e" });
    tileMs.push(r.ms);
    urls[t.idx] = URL.createObjectURL(r.blob);
  }
  const s0 = performance.now();
  const slim = { tiles: plan.tiles, colSpans: plan.colSpans, rowSpans: plan.rowSpans, out: plan.out, gx: plan.gx };
  const st = await rpc("stitch", { url, plan: slim, urls, opts: { lock: true, align: true, format: "image/webp", quality: 0.92, pad: sc.STEPPE_PAD } });
  const stitchMs = performance.now() - s0;
  await fetch("/save/" + id + ".webp", { method: "POST", body: st.blob });
  urls.forEach((u) => URL.revokeObjectURL(u));
  return { src: dims.w + "x" + dims.h, out: st.width + "x" + st.height, tiles: plan.tiles.length, grid: plan.cols.length + "x" + plan.rows.length, T: plan.T, passes: plan.passes,
    tileMs, stitchMs: Math.round(stitchMs), totalMs: Math.round(performance.now() - t0), bytes: st.blob.size,
    shifts: st.shifts.filter((s) => s.used).map((s) => [s.idx, s.dx, s.dy]), lockMean: Math.round(st.locks.reduce((a, l) => a + l.mean, 0) / Math.max(1, st.locks.length) * 10) / 10 };
};
return true;`;
await page.ev(SETUP);

const results = {};
for (const c of CASES) {
  await post("/free", { unload_models: true, free_memory: true }); await sleep(3000);
  const base = { vram: vramNow(), ram: ramNow() };
  const tr = startTrace(path.join(outDir, `${c.id}.trace.json`));
  let r, err = null;
  try { r = await page.ev(`return await window.__e2e(${JSON.stringify({ ...c, hff: 0.9 })});`, 20 * 60 * 1000); }
  catch (e) { err = String(e?.message ?? e); }
  await sleep(1500);
  const held = { vram: vramNow(), ram: ramNow() };
  const { g, r: rr } = tr.stop();
  await post("/free", { unload_models: true, free_memory: true }); await sleep(3000);
  const freed = { vram: vramNow(), ram: ramNow() };
  const busy = g.filter((x) => x.util > 0);
  results[c.id] = {
    ...(r ?? {}), err, baseline: base, heldAfter: held, afterFree: freed,
    peakVram: Math.max(...g.map((x) => x.mem).filter(Number.isFinite)), peakRam: Math.max(...rr.map((x) => x.mb).filter(Number.isFinite)),
    gpuUtilMean: busy.length ? Math.round(busy.reduce((a, x) => a + x.util, 0) / busy.length) : 0, gpuUtilMax: Math.max(0, ...g.map((x) => x.util).filter(Number.isFinite)), samples: g.length
  };
  console.log(c.id, JSON.stringify(results[c.id]));
  if (err && /Failed to fetch|not reachable/.test(err)) break;
}
fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(results, null, 1));
try { ch.kill("SIGINT"); } catch { /* gone */ }
await sleep(2000);
server.close();
process.exit(0);
