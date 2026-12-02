// node check_randn.mjs: the JS torch.randn port against torch's own numbers (results/randn/*.bin from check_randn.py)
import fs from "node:fs";
import path from "node:path";
import { torchRandn } from "./torch-randn.mjs";
const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, "$1")), "results", "randn");
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".bin"))) {
  const [, seed, n] = f.match(/randn_(\d+)_(\d+)\.bin/);
  const b = fs.readFileSync(path.join(dir, f));
  const ref = new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4);
  if (+n < 16) { console.log(f, "skipped (n < 16: torch uses another path)"); continue; }
  const js = torchRandn(+seed, +n);
  let max = 0, maxRel = 0, exact = 0;
  for (let i = 0; i < ref.length; i++) { const d = Math.abs(js[i] - ref[i]); max = Math.max(max, d); maxRel = Math.max(maxRel, d / Math.max(1e-6, Math.abs(ref[i]))); if (d === 0) exact++; }
  console.log(f, `n=${n} maxAbs=${max.toExponential(2)} maxRel=${maxRel.toExponential(2)} bit-exact=${(100 * exact / ref.length).toFixed(2)}%`);
}
