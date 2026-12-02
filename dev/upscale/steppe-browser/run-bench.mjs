// Steppe in the browser, the driver: a small static server (this module's folder + the test inputs), ONE private headless
// Chrome with WebGPU on the real GPU, the page code bench-page.mjs, and a VRAM trace (nvidia-smi every 100 ms).
//   node run-bench.mjs limits
//   node run-bench.mjs probe <manifest> [<manifest> ...]        each chain alone on random input: cold + warm ms, peak VRAM
//   node run-bench.mjs case <id> [--fp32]                       one whole picture, tiles saved to results/<id>/
// Cases: portrait_x2, portrait_x4, map_x2, map_x4 (inputs in results/in/). Never touches port 30000 or ComfyUI.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MOD = path.resolve(HERE, "../../..");
const DATA = path.resolve(MOD, "../..");
const RES = path.join(HERE, "results");
const { connectBrowser, Page, newContext, sleep } = await import("file:///" + path.join(DATA, "dev-shared/harness/lib/cdp.mjs").replace(/\\/g, "/"));
const [mode, ...rest] = process.argv.slice(2);
const flag = (k) => rest.includes(k);
const prec = flag("--fp32") ? "fp32" : "fp16";

let saveDir = RES;
const TYPES = { ".mjs": "text/javascript", ".js": "text/javascript", ".png": "image/png", ".webp": "image/webp", ".html": "text/html", ".json": "application/json", ".wasm": "application/wasm" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "POST" && u.pathname.startsWith("/save/")) {
    const name = path.basename(decodeURIComponent(u.pathname.slice(6)));
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => { fs.mkdirSync(saveDir, { recursive: true }); fs.writeFileSync(path.join(saveDir, name), Buffer.concat(chunks)); res.end("ok"); });
    return;
  }
  if (u.pathname === "/" || u.pathname === "/blank.html") { res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><meta charset=utf-8><title>steppe bench</title><body>steppe bench</body>"); return; }
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
  const root = rel.startsWith("in/") ? RES : MOD;
  const file = path.resolve(root, rel);
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.statusCode = 404; res.end(); return; }
  res.setHeader("Content-Type", TYPES[path.extname(file)] ?? "application/octet-stream");
  res.setHeader("Content-Length", fs.statSync(file).size);
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const vramNow = () => Number(execSync("nvidia-smi --query-gpu=memory.used --format=csv,noheader,nounits", { encoding: "utf8" }).trim());
function trace() {
  const p = spawn("nvidia-smi", ["--query-gpu=memory.used,utilization.gpu", "--format=csv,noheader,nounits", "-lms", "100"], { stdio: ["ignore", "pipe", "ignore"] });
  const g = [];
  p.stdout.on("data", (d) => { for (const l of String(d).split(/\r?\n/)) { const [m, u] = l.split(",").map((x) => Number(x)); if (Number.isFinite(m)) g.push({ t: Date.now(), m, u }); } });
  return { mark: () => g.length, peak: (from = 0) => Math.max(0, ...g.slice(from).map((x) => x.m)), stop() { p.kill(); return g; } };
}
const freeRam = () => { try { return Math.round(Number(execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory"`, { encoding: "utf8" }).trim()) / 1024); } catch { return -1; } };

const base = vramNow();
const CHROME = path.join(DATA, "modules/moinen-maps/dev/tools/chrome.mjs");
const ch = spawn(process.execPath, [CHROME, "--port", "0", "--chrome", process.env.BENCH_CHROME ?? "chrome", "--w", "800", "--h", "600",
  "--flags", "--enable-unsafe-webgpu --enable-features=WebGPUDeveloperFeatures --ignore-gpu-blocklist --enable-gpu --use-angle=d3d11"], { stdio: ["ignore", "pipe", "inherit"] });
const cport = await new Promise((res, rej) => { let buf = ""; ch.stdout.on("data", (d) => { buf += d; const m = buf.match(/\{[^}]*"port":(\d+)/); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error("browser start timeout")), 60000); });
const b = await connectBrowser(cport);
const page = new Page(b, process.env.BENCH_CTX ? await newContext(b) : undefined, "steppe");
await page.open(`${origin}/blank.html`);
await sleep(300);
await page.ev(`window.B = await import("/dev/upscale/steppe-browser/bench-page.mjs"); return true;`);
const ev = (src, t = 30 * 60 * 1000) => page.ev(src, t);
const out = { mode, args: rest, at: new Date().toISOString(), vramBase: base, ramFreeStart: freeRam() };
const tr = trace();

try {
  out.limits = await ev(`return await B.limits();`);
  console.log("limits", JSON.stringify(out.limits));
  if (mode === "probe") {
    out.probes = {};
    for (const name of rest.filter((x) => !x.startsWith("--"))) {
      const m0 = tr.mark();
      const ld = await ev(`return await B.load(${JSON.stringify([name])});`);
      const afterLoad = vramNow();
      const r = await ev(`return await B.probeChain(${JSON.stringify(name)}, 3);`);
      await sleep(400);
      const peak = tr.peak(m0);
      await ev(`await B.release(); return true;`);
      await sleep(1500);
      out.probes[name] = { load: { fetchMs: ld.fetchMs, createMs: ld.createMs, MB: Math.round(ld.bytes / 1048576) }, runMs: r.ms, bad: r.bad ?? 0,
        vramAfterLoadMB: afterLoad - base, peakMB: peak - base, afterReleaseMB: vramNow() - base };
      console.log(name, JSON.stringify(out.probes[name]), "freeRAM", freeRam());
      if (freeRam() < 2000) throw new Error("available RAM < 2000 MB: stopped (owner rule)");
    }
  } else if (mode === "case") {
    const id = rest[0];
    const CASES = {
      portrait_x2: { file: "portrait.png", passes: 1 }, portrait_x4: { file: "portrait.png", passes: 2 },
      map_x2: { file: "map1080.png", passes: 1 }, map_x4: { file: "map1080.png", passes: 2 },
      tile_x2: { file: "tile512.png", passes: 1 }, tile_x4: { file: "tile256.png", passes: 2 }
    };
    const c = CASES[id];
    const S = c.passes === 1 ? Number(process.env.S2 ?? 512) : Number(process.env.S4 ?? 256);
    const O = Number(process.env.OVERLAP ?? 32);
    const DYN = !!process.env.DYN;
    const enc = DYN ? `enc_${prec}` : `enc${S}_${prec}`, dec = DYN ? `dec_${prec}` : `dec${S / 2 ** (3 - c.passes)}_${prec}`;
    const steppe = DYN ? Array(c.passes).fill(`steppe_${prec}`) : c.passes === 1 ? [`steppe${S / 8}_${prec}`] : [`steppe${S / 8}_${prec}`, `steppe${S / 4}_${prec}`];
    const dims = JSON.parse(execSync(`node -e "const b=require('fs').readFileSync(process.argv[1]);console.log(JSON.stringify({w:b.readUInt32BE(16),h:b.readUInt32BE(20)}))" "${path.join(RES, "in", c.file)}"`, { encoding: "utf8" }));
    const axis = (n) => { if (n <= S) return [0]; const xs = []; for (let x = 0; ; x += S - O) { if (x + S >= n) { xs.push(n - S); break; } xs.push(x); } return xs; };
    const xs = axis(dims.w), ys = axis(dims.h);
    const tiles = [];
    for (const y of ys) for (const x of xs) tiles.push({ idx: tiles.length, x, y, w: Math.min(S, dims.w - x), h: Math.min(S, dims.h - y) });
    saveDir = path.join(RES, `${id}_${prec}${process.env.TAG ?? ""}`);
    fs.mkdirSync(saveDir, { recursive: true });
    const layout = { id, file: c.file, src: dims, S, O, scale: 2 ** c.passes, prec, tiles, hff: 0.9, enc, steppe, dec };
    fs.writeFileSync(path.join(saveDir, "layout.json"), JSON.stringify(layout, null, 1));
    const m0 = tr.mark();
    const t0 = Date.now();
    const ld = await ev(`return await B.load(${JSON.stringify([...new Set([enc, ...steppe, dec])])});`);
    out.load = { fetchMs: ld.fetchMs, createMs: ld.createMs, MB: Math.round(ld.bytes / 1048576), wallMs: Date.now() - t0 };
    console.log("load", JSON.stringify(out.load));
    out.tiles = [];
    const t1 = Date.now();
    for (const t of tiles) {
      const r = await ev(`return await B.tile(${JSON.stringify({ enc, steppe, dec, S, url: "/in/" + c.file, rect: t, seed: t.idx + 1, hff: 0.9, save: `tile${String(t.idx).padStart(3, "0")}.png` })});`);
      out.tiles.push(r);
      if (t.idx < 2 || t.idx === tiles.length - 1) console.log("tile", t.idx, JSON.stringify(r));
      const fr = freeRam();
      if (fr >= 0 && fr < 2000) throw new Error(`available RAM ${fr} MB < 2000 MB: stopped (owner rule)`);
    }
    out.runMs = Date.now() - t1;
    out.tilesN = tiles.length;
    out.firstTileMs = out.tiles[0].totalMs;
    out.warmTileMeanMs = Math.round(out.tiles.slice(1).reduce((a, r) => a + r.totalMs, 0) / Math.max(1, tiles.length - 1));
    out.peakMB = tr.peak(m0) - base;
    out.coldTotalMs = out.load.wallMs + out.runMs;
    // warm: the same picture again with the sessions kept (what a second upscale in the same page costs)
    if (!flag("--no-warm")) {
      const m1 = tr.mark();
      const t2 = Date.now();
      for (const t of tiles) await ev(`return await B.tile(${JSON.stringify({ enc, steppe, dec, S, url: "/in/" + c.file, rect: t, seed: t.idx + 1, hff: 0.9 })});`);
      out.warmRunMs = Date.now() - t2;
      out.warmPeakMB = tr.peak(m1) - base;
    }
    await ev(`await B.release(); return true;`);
    await sleep(1500);
    out.afterReleaseMB = vramNow() - base;
    console.log("case", id, JSON.stringify({ tiles: tiles.length, load: out.load, runMs: out.runMs, warmRunMs: out.warmRunMs, firstTileMs: out.firstTileMs, warmTileMeanMs: out.warmTileMeanMs, peakMB: out.peakMB, afterReleaseMB: out.afterReleaseMB }));
  }
} catch (e) {
  out.error = String(e?.message ?? e);
  console.error("ERROR", out.error);
}
out.ramFreeEnd = freeRam();
tr.stop();
const f = path.join(RES, `bench-${mode}-${rest.filter((x) => !x.startsWith("--")).join("+").slice(0, 60)}-${prec}-${Date.now()}.json`);
fs.mkdirSync(RES, { recursive: true });
fs.writeFileSync(f, JSON.stringify(out, null, 1));
console.log("wrote", f);
try { ch.kill("SIGINT"); } catch { /* gone */ }
await sleep(2500);
server.close();
process.exit(0);
