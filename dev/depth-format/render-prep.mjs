// Dumps the conditioned depth (module pipeline: decodePng -> depthFromPng -> conditionDepth) of one map stored as
// 16-bit / 12-bit (png16 container) / 8-bit grey PNG, for render.py. Two resolutions:
//   full_*  = full map, float32 (the still image, worst case: nothing hides the steps)
//   port_*  = exactly the sheet-portrait path (box-downscale to <= 1024 px, RGBA16F half floats)
// and, for 8-bit, both "as the module loads it" (auto de-quantize filter) and "raw" (de-quantize off).
// Run: node dev/depth-format/render-prep.mjs [map.png]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeDepthPng16, encodeGray8 } from "../../scripts/depth/post.mjs";
import { decodePng } from "../../scripts/img/png.mjs";
import { depthFromPng, conditionDepth, boxFactorFor, toHalf } from "../../scripts/parallax/parallax-core.mjs";
import { halfToFloat } from "../../scripts/img/half.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, "out", "dump");
fs.mkdirSync(OUT, { recursive: true });
const mapFile = process.argv[2] ?? path.join(HERE, "in", "maps", "cecil-stedman-mx2fazo8mp5-webp-cb2nvppeg8.generative-mx2fbpds_depth.png");
const COND = { dilatePx: 2, normalBlurPx: 0, normals: "guided" }; // portrait.mjs portraitCondition(viewDefaults())

const bytes = new Uint8Array(fs.readFileSync(mapFile));
const png = await decodePng(bytes);
const { w, h } = png, U = png.data;
const q12 = Float32Array.from(U, (v) => Math.round(Math.round((v * 4095) / 65535) * 65535 / 4095) / 65535);
const variants = {
  "16": bytes,
  "12": await encodeDepthPng16(q12, w, h),
  "8": await encodeGray8(Float32Array.from(U, (v) => v / 65535), w, h)
};
const write = (name, R, G, ww, hh) => {
  fs.writeFileSync(path.join(OUT, `${name}_R.f32`), Buffer.from(R.buffer));
  fs.writeFileSync(path.join(OUT, `${name}_G.f32`), Buffer.from(G.buffer));
  fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify({ w: ww, h: hh }));
};
for (const [k, b] of Object.entries(variants)) {
  const p = await decodePng(b);
  for (const [res, factor, half] of [["full", 1, false], ["port", boxFactorFor(w, h, 1024), true]]) {
    const src = depthFromPng(p, { factor });
    for (const deq of k === "8" ? ["auto", false] : ["auto"]) {
      const c = conditionDepth(src, { ...COND, dequantize: deq });
      const n = c.w * c.h, R = new Float32Array(n), G = new Float32Array(n);
      const hv = half ? toHalf(c.rgba) : null;
      for (let i = 0; i < n; i++) {
        R[i] = hv ? halfToFloat(hv[4 * i]) : c.rgba[4 * i];
        G[i] = hv ? halfToFloat(hv[4 * i + 1]) : c.rgba[4 * i + 1];
      }
      const name = `${res}_${k}${k === "8" ? (deq ? "_deq" : "_raw") : ""}`;
      write(name, R, G, c.w, c.h);
      console.log(name, c.w, c.h, JSON.stringify(c.info));
    }
  }
}
