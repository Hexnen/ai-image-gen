// Runs dev/upscale/pipeline-ask-live.mjs (D220-D226) in one private headless browser as GM "claude" on a LANE (never 30000).
//   node dev/upscale/pipeline-ask-run.mjs <out.json> [--port 30001]
// The lane must be up and held (lane-prep.ps1 up -agent <n> -lane 1 -aigen <live tree>);
// Steppe runs in the page (WebGPU; the model is asset "steppe": the pinned public HF repo moinen/steppe-flux2-onnx-web, P30;
// a fresh browser profile downloads it after the GM's yes). OFFLINE for providers: the guard of net-guard.mjs (as steppe-live.mjs:
// paid providers and every Hugging Face URL except the pinned Steppe files are refused).
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.resolve(HERE, "../../../..");
const fileUrl = (p) => `file:///${p.replace(/\\/g, "/")}`;
const { connectBrowser, Page, sleep } = await import(fileUrl(path.join(DATA, "dev-shared/harness/lib/cdp.mjs")));
const args = process.argv.slice(2);
const out = args.find((a) => !a.startsWith("--"));
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const port = Number(opt("--port", 30001));
if (!out || port === 30000) { console.error("usage: node dev/upscale/pipeline-ask-run.mjs <out.json> [--port 30001] (never 30000)"); process.exit(2); }
const ORIGIN = `http://127.0.0.21:${port}`;
const { GUARD } = await import(fileUrl(path.join(HERE, "net-guard.mjs")));

const CHROME = path.join(DATA, "modules/moinen-maps/dev/tools/chrome.mjs");
const ch = spawn(process.execPath, [CHROME, "--port", "0", "--chrome", "chrome", "--w", "1600", "--h", "900",
  "--flags", "--enable-unsafe-webgpu --ignore-gpu-blocklist --enable-gpu --use-angle=d3d11"], { stdio: ["ignore", "pipe", "inherit"] });
let b;
try {
  const cport = await new Promise((res, rej) => { let buf = ""; ch.stdout.on("data", (d) => { buf += d; const m = buf.match(/\{[^}]*"port":(\d+)/); if (m) res(Number(m[1])); }); setTimeout(() => rej(new Error("browser start timeout")), 60000); });
  b = await connectBrowser(cport);
  const ctx = undefined;   // the default context: Chrome (WebGPU for Steppe) cannot open a tab in a new one headless
  const probe = new Page(b, ctx, "probe"); await probe.open(`${ORIGIN}/join`);
  let users = [];
  for (let i = 0; i < 40 && !users.length; i++) { await sleep(500); users = await probe.ev("return [...document.querySelectorAll('select[name=userid] option')].map((o) => [o.value, o.textContent.trim()])").catch(() => []); }
  await probe.close();
  const gmId = users.find(([, n]) => n === "claude")?.[0];
  const gm = new Page(b, ctx, "gm"); gm.preloadSrc = GUARD; await gm.open(); await gm.join(ORIGIN, gmId);
  for (let i = 0; i < 60 && !(await gm.ev("return !!game.modules.get('moinens-ai-gen')?.api", 5000).catch(() => false)); i++) await sleep(250);
  await gm.s("Emulation.setDeviceMetricsOverride", { width: 1600, height: 900, deviceScaleFactor: 1, mobile: false });
  const res = await gm.ev(`const m = await import("/modules/moinens-ai-gen/dev/upscale/pipeline-ask-live.mjs?v=${Date.now()}");
    const r = await m.run();
    r.guardHits = globalThis.__guardHits; r.lang = game.i18n.lang; r.user = game.user.name;
    await m.cleanup();
    return r;`, 600000);
  fs.writeFileSync(out, JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
} catch (e) {
  console.error("FAILED", e?.stack ?? e);
  process.exitCode = 1;
} finally {
  try { await b?.close?.(); } catch { /* gone */ }
  ch.kill();
}
