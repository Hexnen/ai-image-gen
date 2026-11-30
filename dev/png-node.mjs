// Minimal PNG read / write for node dev scripts (no dependencies): 8-bit greyscale / RGB / RGBA / grey+alpha /
// palette, non-interlaced; decoded to straight-alpha RGBA. Writes RGBA through scripts/depth/post.mjs encodePng.
// Used by dev/keycut-d12-rerun.mjs (the D12 pictures are 8-bit RGB / RGBA PNGs).
import fs from "node:fs";
import zlib from "node:zlib";
import { encodePng } from "../scripts/depth/post.mjs";

const CH = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };

/** @returns {{w:number, h:number, px:Uint8ClampedArray, hadAlpha:boolean}}  px = RGBA */
export function readPng(file) {
  const buf = fs.readFileSync(file);
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error(`${file}: not a PNG`);
  let o = 8, w = 0, h = 0, depth = 0, type = 0, inter = 0, pal = null, trns = null;
  const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), t = buf.toString("ascii", o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + len);
    if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); depth = d[8]; type = d[9]; inter = d[12]; }
    else if (t === "PLTE") pal = d;
    else if (t === "tRNS") trns = d;
    else if (t === "IDAT") idat.push(d);
    else if (t === "IEND") break;
    o += 12 + len;
  }
  if (depth !== 8 || inter || !CH[type]) throw new Error(`${file}: unsupported PNG (depth ${depth}, type ${type}, interlace ${inter})`);
  const bpp = CH[type], stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat));
  const img = new Uint8Array(stride * h);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], s = y * (stride + 1) + 1, r = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? img[r + x - bpp] : 0, b = y ? img[r - stride + x] : 0, c = x >= bpp && y ? img[r - stride + x - bpp] : 0;
      const v = raw[s + x];
      img[r + x] = (f === 0 ? v : f === 1 ? v + a : f === 2 ? v + b : f === 3 ? v + ((a + b) >> 1) : v + paeth(a, b, c)) & 0xff;
    }
  }
  const N = w * h, px = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    const q = i * bpp, p = i * 4;
    if (type === 6) { px[p] = img[q]; px[p + 1] = img[q + 1]; px[p + 2] = img[q + 2]; px[p + 3] = img[q + 3]; }
    else if (type === 2) { px[p] = img[q]; px[p + 1] = img[q + 1]; px[p + 2] = img[q + 2]; px[p + 3] = 255; }
    else if (type === 0) { px[p] = px[p + 1] = px[p + 2] = img[q]; px[p + 3] = 255; }
    else if (type === 4) { px[p] = px[p + 1] = px[p + 2] = img[q]; px[p + 3] = img[q + 1]; }
    else { const k = img[q]; px[p] = pal[k * 3]; px[p + 1] = pal[k * 3 + 1]; px[p + 2] = pal[k * 3 + 2]; px[p + 3] = trns && k < trns.length ? trns[k] : 255; }
  }
  return { w, h, px, hadAlpha: type === 4 || type === 6 || !!trns };
}

/** Write straight-alpha RGBA as a PNG file. */
export async function writePng(file, px, w, h) {
  const bytes = await encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw: new Uint8Array(px.buffer, px.byteOffset, w * h * 4) }, async (b) => new Uint8Array(zlib.deflateSync(b, { level: 6 })));
  fs.writeFileSync(file, bytes);
}
