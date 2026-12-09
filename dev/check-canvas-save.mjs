// 2026-12-09 check (not a node test: it needs a real browser encoder): the canvas handed straight to the saver gives the SAME
// output as the old path (canvas -> PNG -> saver decodes -> WebP), and how much time it saves. Headless Chrome, a local static
// server on 127.0.0.1, the module's own scripts/optimize.mjs (the built-in encoder path, the one Foundry uses without
// local-media-optimizer; with it the old path did the same canvas encode inside the optimizer). No Foundry, no network, no keys.
//   node dev/check-canvas-save.mjs [picture ...]   pictures = raw model files (JPEG / PNG / WebP) to finish like a sketch map
//                                                   (drawn into a map-size canvas, longer side up to 8192); none = synthetic
//   Prints per case: old / new time (ms, median of RUNS rounds, default 3), output bytes, whether the encoded files are byte-identical, decoded pixel diff.
// Env CHROME = chrome.exe path (default: the standard Windows install).
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHROME = process.env.CHROME || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const RUNS = Math.max(1, Number(process.env.RUNS) || 3);   // env RUNS: timing rounds per case (median reported)
const inputs = process.argv.slice(2).map((p) => path.resolve(p));
for (const p of inputs) if (!fs.existsSync(p)) { console.error(`not found: ${p}`); process.exit(1); }

const PAGE = `<!doctype html><meta charset=utf-8><script type=module>
const post = (u, o) => fetch(u, { method: "POST", body: JSON.stringify(o) });
addEventListener("unhandledrejection", (e) => post("/log", { error: String(e.reason?.stack ?? e.reason) }).then(() => post("/done", {})));
try {
  const O = await import("/mod/scripts/optimize.mjs");
  const N = ${JSON.stringify(inputs.length)}, RUNS = ${JSON.stringify(RUNS)};
  const opts = O.outputOptsFromConfig({ outQuality: 0.85, outMaxEdge: 8192, outFormat: "webp" });   // an unsaved type: auto
  const pixels = async (blob) => { const b = await createImageBitmap(blob); const c = new OffscreenCanvas(b.width, b.height); const x = c.getContext("2d"); x.drawImage(b, 0, 0); b.close(); return x.getImageData(0, 0, c.width, c.height).data; };
  const synthetic = (W, H, alpha) => {
    const c = new OffscreenCanvas(W, H), x = c.getContext("2d", { willReadFrequently: true });
    const g = x.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#203040"); g.addColorStop(0.5, "#c08040"); g.addColorStop(1, "#40a060");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    let s = 7; const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
    for (let i = 0; i < 4000; i++) { x.fillStyle = "hsl(" + (rnd() * 360) + " 60% " + (20 + rnd() * 60) + "%)"; x.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 60, 2 + rnd() * 60); }
    x.font = Math.round(H / 20) + "px serif"; x.fillStyle = "#fff"; x.fillText("Szkic 4K / 8K", W / 10, H / 2);
    if (alpha) { x.globalCompositeOperation = "destination-in"; const r = x.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, W / 2); r.addColorStop(0.6, "rgba(0,0,0,1)"); r.addColorStop(1, "rgba(0,0,0,0)"); x.fillStyle = r; x.fillRect(0, 0, W, H); }
    x.getImageData(0, 0, 1, 1);
    return c;
  };
  const fromPicture = async (i) => {
    // not Response.blob(): in headless Chrome with a custom --user-data-dir it fails with "Failed to fetch" on large bodies
    const raw = new Blob([await (await fetch("/in/" + i)).arrayBuffer()]);
    const bmp = await createImageBitmap(raw);
    const s = Math.min(1, 8192 / Math.max(bmp.width, bmp.height));
    const W = Math.round(bmp.width * s), H = Math.round(bmp.height * s);
    // like sketch-flow finishPainting: a willReadFrequently canvas, the picture drawn at the map size, pixels read (drift / alpha)
    const c = new OffscreenCanvas(W, H), x = c.getContext("2d", { willReadFrequently: true });
    x.imageSmoothingQuality = "high"; x.drawImage(bmp, 0, 0, W, H); bmp.close(); x.getImageData(0, 0, W, H);
    return c;
  };
  const cases = N ? Array.from({ length: N }, (_, i) => ({ id: "picture " + i, make: () => fromPicture(i), alpha: false }))
    : [{ id: "synthetic 4K", make: () => synthetic(4380, 3504), alpha: false }, { id: "synthetic 8K", make: () => synthetic(8192, 6554), alpha: false },
       { id: "synthetic 2K tile with feathered alpha", make: () => synthetic(2048, 2048, true), alpha: true }];
  for (const k of cases) {
    const c = await k.make();
    const o = { ...opts, ...(k.alpha ? { alpha: true } : {}) };
    // RUNS rounds (median timing); outputs of the last round are compared
    const med = (v) => [...v].sort((p, q) => p - q)[v.length >> 1];
    const T = { png: [], oldSave: [], old: [], now: [] };
    let png, old, now;
    for (let r = 0; r < RUNS; r++) {
      // OLD: the finished canvas -> PNG (finishPainting), the saver decodes it and encodes WebP
      let t = performance.now();
      png = await c.convertToBlob({ type: "image/png" });
      const tp = performance.now() - t;
      t = performance.now();
      old = await O.optimizeForSave(png, o);
      const ts = performance.now() - t;
      T.png.push(tp); T.oldSave.push(ts); T.old.push(tp + ts);
      // NEW: the canvas straight to the saver
      t = performance.now();
      now = await O.optimizeForSave(c, o);
      T.now.push(performance.now() - t);
    }
    const tPng = med(T.png), tOldSave = med(T.oldSave), tOld = med(T.old), tNew = med(T.now);
    const a = new Uint8Array(await old.blob.arrayBuffer()), b = new Uint8Array(await now.blob.arrayBuffer());
    const sameBytes = a.length === b.length && a.every((v, i) => v === b[i]);
    const pa = await pixels(old.blob), pb = await pixels(now.blob);
    let diff = 0, max = 0;
    for (let i = 0; i < pa.length; i++) { const d = Math.abs(pa[i] - pb[i]); if (d) { diff++; if (d > max) max = d; } }
    // the source canvas itself against both (what the WebP made of it is the same for both paths when diff = 0)
    await post("/log", { case: k.id, w: c.width, h: c.height, quality: now.quality, oldVia: old.via, newVia: now.via,
      runs: RUNS, oldMs: Math.round(tOld), oldPngMs: Math.round(tPng), oldSaveMs: Math.round(tOldSave), newMs: Math.round(tNew),
      savedMs: Math.round(tOld - tNew), oldAllMs: T.old.map(Math.round), newAllMs: T.now.map(Math.round), oldBytes: old.blob.size, newBytes: now.blob.size, pngBytes: png.size,
      sameBytes, diffBytes: diff, maxDiff: max, samePixels: diff === 0 && pa.length === pb.length });
  }
} catch (e) { await post("/log", { error: String(e?.stack ?? e) }); }
await post("/done", {});
</script>`;

const TYPES = { ".mjs": "text/javascript", ".js": "text/javascript", ".json": "application/json" };
let chrome = null;
const results = [];
const srv = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  if (req.method === "GET") {
    if (u.pathname === "/") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
    let f = null;
    if (u.pathname.startsWith("/in/")) f = inputs[Number(u.pathname.slice(4))];
    else if (u.pathname.startsWith("/mod/")) {
      f = path.resolve(MOD, decodeURIComponent(u.pathname.slice(5)));
      if (!f.startsWith(MOD + path.sep)) f = null;
    }
    if (!f || !fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream", "cache-control": "no-store" });
    return fs.createReadStream(f).pipe(res);
  }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    res.writeHead(200); res.end("ok");
    if (u.pathname === "/log") { const o = JSON.parse(Buffer.concat(chunks).toString()); results.push(o); console.log(JSON.stringify(o)); }
    if (u.pathname === "/done") finish(0);
  });
});
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "aig-canvas-save-"));
function finish(code) {
  try { chrome?.kill(); } catch { /* gone */ }
  srv.close();
  setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still locked */ } process.exit(code || (results.some((r) => r.error || !r.samePixels) ? 1 : 0)); }, 500);
}
srv.listen(0, "127.0.0.1", () => {
  const { port } = srv.address();
  chrome = spawn(CHROME, ["--headless=new", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check",
    "--js-flags=--max-old-space-size=8192", `http://127.0.0.1:${port}/`], { stdio: "ignore" });
  setTimeout(() => { console.log("TIMEOUT"); finish(1); }, 20 * 60 * 1000);
});
