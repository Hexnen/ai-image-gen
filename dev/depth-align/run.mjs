// Runs scripts/depth/align.mjs on dumped files of one image (dump.py) and writes the post-processed original and aligned
// maps (16-bit PNG) + raw floats for the overlay/parallax renders. usage: node run.mjs <dir>
import fs from "node:fs";
import { imageToDepth, luminance, postProcess, encodeDepthPng16, POST_DEFAULTS } from "../../scripts/depth/post.mjs";
import { alignDepth, measure, alignSummary } from "../../scripts/depth/align.mjs";
const dir = process.argv[2];
const meta = JSON.parse(fs.readFileSync(`${dir}/meta.json`, "utf8"));
const { w, h, cw, ch } = meta;
const pic = new Uint8ClampedArray(fs.readFileSync(`${dir}/pic.rgba`));
const cand = new Uint8ClampedArray(fs.readFileSync(`${dir}/cand.rgba`));
const D = imageToDepth(cand, cw, ch, w, h);
const L = luminance(pic, w, h);
const R = meta.ref ? new Float32Array(new Uint8Array(fs.readFileSync(`${dir}/ref.f32`)).buffer) : null;
const out = { image: dir };
if (R) {
  out.refSelf = measure(R, w, h, { ref: { depth: R } });
  out.refEdges = measure(R, w, h, { L });
}
out.genEdges = measure(D, w, h, { L });
const r = alignDepth(D, w, h, { ref: R ? { depth: R } : null, L });
Object.assign(out, { status: r.status, warped: r.warped, before: r.before, after: r.after, global: r.global, field: r.field, ms: r.ms, summary: alignSummary(r) });
if (r.warped) out.alignedEdges = measure(r.D, w, h, { L });
const post = (X) => postProcess(X, { w, h, guide: luminance(pic, w, h), post: POST_DEFAULTS, modelSize: Math.min(cw, ch) }).depth;
const P0 = post(D), P1 = post(r.D);
fs.writeFileSync(`${dir}/gen_post.f32`, Buffer.from(P0.buffer));
fs.writeFileSync(`${dir}/aligned_post.f32`, Buffer.from(P1.buffer));
fs.writeFileSync(`${dir}/aligned_depth.png`, await encodeDepthPng16(P1, w, h));
fs.writeFileSync(`${dir}/result.json`, JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 1));
