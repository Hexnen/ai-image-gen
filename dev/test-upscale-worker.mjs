// Bughunt r5: the upscale worker is shared by every Upscale window. A 'load' sent by another window while a job cuts
// tiles must not swap the image under that job: tile / stitch name their image and ops run one at a time.
// Canvas / bitmap stubs only (no pixels). Run from the module folder: node dev/test-upscale-worker.mjs
import assert from "node:assert/strict";

const sent = [];
globalThis.self = { postMessage: (m) => sent.push(m) };
globalThis.fetch = async (url) => { await new Promise((r) => setTimeout(r, url.includes("slow") ? 20 : 2)); return new Response(url); };
globalThis.createImageBitmap = async (blob) => ({ tag: await blob.text(), width: 100, height: 100, close() {} });
const drawnFrom = [];
globalThis.OffscreenCanvas = class {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() {
    return {
      drawImage: (img) => { if (img?.tag) drawnFrom.push(img.tag); },
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255) }),
      fillRect() {}, strokeRect() {}, putImageData() {}
    };
  }
  async convertToBlob() { return new Blob(["x"]); }
  transferToImageBitmap() { return { width: this.width, height: this.height, close() {} }; }
};

await import("../scripts/upscale/upscale-worker.mjs");
const call = (msg) => new Promise((resolve) => {
  const n = sent.length;
  self.onmessage({ data: msg });
  const poll = () => { const m = sent.slice(n).find((x) => x.id === msg.id && !x.progress); m ? resolve(m) : setTimeout(poll, 1); };
  poll();
});

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("another window's load during a job: the job's tile is still cut from its own image", async () => {
  assert.equal((await call({ id: 1, op: "load", url: "http://x/actor-portrait.png" })).ok, true);
  drawnFrom.length = 0;
  // window B opens (load of the scene map, slow) and window A asks for its next tile right after
  const [b, a] = await Promise.all([
    call({ id: 2, op: "load", url: "http://x/slow-scene-map.png" }),
    call({ id: 3, op: "tile", url: "http://x/actor-portrait.png", rect: { x: 0, y: 0, w: 50, h: 50 }, R: 64 })
  ]);
  assert.equal(b.ok, true); assert.equal(a.ok, true, a.error);
  assert.equal(drawnFrom.at(-1), "http://x/actor-portrait.png", "A's tile comes from A's image");
});

await test("a tile without a loaded image still says so (no url, after release)", async () => {
  await call({ id: 4, op: "release" });
  const r = await call({ id: 5, op: "tile", rect: { x: 0, y: 0, w: 5, h: 5 }, R: 8 });
  assert.equal(r.ok, false); assert.match(r.error, /No map loaded/);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
