// node dev/test-gpu-io.mjs — 2026-12-03 (owner: "Tak, zbadaj": a ToonOut cutout pushed the renderer to ~6.5 GB): tensors in and
// out of ORT's WebGPU device without its WASM heap (scripts/ml/gpu-io.mjs), and that the ToonOut chain uses them.
// The GPU is a mock that keeps WebGPU's rules (4-byte offsets / sizes, bounds, map before read) and records the largest
// single write and staging buffer.
import assert from "node:assert/strict";
import fs from "node:fs";
import { ioChunks, gpuSize, uploadBytes, downloadBytes, gpuFeeds, cpuTensor, GPU_IO_CHUNK, GPU_IO_TYPED, elements } from "../scripts/ml/gpu-io.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

function mockDevice() {
  const stats = { maxWrite: 0, maxStaging: 0, buffers: [] };
  const four = (n, what) => assert.equal(n % 4, 0, `${what} ${n} is not a multiple of 4`);
  const device = {
    stats,
    createBuffer({ size, usage }) {
      const b = { size, usage, data: new Uint8Array(size), mapped: false, destroyed: false,
        async mapAsync(mode, off = 0, n = size) { assert.ok(!b.destroyed); four(off, "map offset"); b.mapped = true; },
        getMappedRange(off = 0, n = size) { assert.ok(b.mapped, "read before map"); return b.data.slice(off, off + n).buffer; },
        unmap() { b.mapped = false; }, destroy() { b.destroyed = true; } };
      if (usage & 1) stats.maxStaging = Math.max(stats.maxStaging, size);
      stats.buffers.push(b);
      return b;
    },
    queue: {
      writeBuffer(buf, off, srcData, srcOff = 0, n) {
        const bytes = ArrayBuffer.isView(srcData) ? new Uint8Array(srcData.buffer, srcData.byteOffset + srcOff, n ?? srcData.byteLength - srcOff)
          : new Uint8Array(srcData, srcOff, n ?? srcData.byteLength - srcOff);
        four(off, "write offset"); four(bytes.length, "write size");
        assert.ok(off + bytes.length <= buf.size, "write out of bounds");
        stats.maxWrite = Math.max(stats.maxWrite, bytes.length);
        buf.data.set(bytes, off);
      },
      submit(cmds) { for (const c of cmds) for (const f of c) f(); }
    },
    createCommandEncoder() {
      const ops = [];
      return { copyBufferToBuffer(s, so, d, dof, n) { four(so, "copy src"); four(dof, "copy dst"); four(n, "copy size");
        assert.ok(so + n <= s.size && dof + n <= d.size, "copy out of bounds"); ops.push(() => d.data.set(s.data.subarray(so, so + n), dof)); },
      finish: () => ops };
    }
  };
  return device;
}
const rand = (n, seed = 1) => { const u = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; u[i] = x >>> 24; } return u; };

// a tiny stand-in for transformers.js Tensor / ORT Tensor (the fields gpu-io uses)
class OrtTensor {
  constructor(type, data, dims) { this.type = type; this.dims = dims; this.location = "cpu"; this.cpuData = data; this.disposed = false; }
  static fromGpuBuffer(gpuBuffer, { dataType, dims }) { const t = new OrtTensor(dataType, undefined, dims); t.location = "gpu-buffer"; t.gpuBuffer = gpuBuffer; return t; }
  dispose() { this.disposed = true; this.cpuData = undefined; }
}
const T = { Tensor: class { constructor(a, b, c) { this.ort_tensor = a instanceof OrtTensor ? a : new OrtTensor(a, b, c); } get data() { return this.ort_tensor.cpuData; } } };

await test("ioChunks: covers every byte once, 4-byte aligned pieces, at most `chunk` each (pure)", () => {
  for (const [n, chunk] of [[0, 8], [1, 8], [3, 8], [4, 8], [17, 8], [64, 8], [65, 16], [1000, 6], [GPU_IO_CHUNK * 2 + 2, GPU_IO_CHUNK]]) {
    const parts = ioChunks(n, chunk);
    let next = 0;
    for (const [i, p] of parts.entries()) {
      assert.equal(p.off, next); assert.ok(p.len > 0 && p.len <= chunk);
      assert.equal(p.off % 4, 0); assert.equal(p.pad % 4, 0); assert.ok(p.pad >= p.len && p.pad - p.len < 4);
      if (i < parts.length - 1) assert.equal(p.len, p.pad, "only the last piece is padded");
      next += p.len;
    }
    assert.equal(next, n, `n=${n} chunk=${chunk}`);
  }
  assert.deepEqual(ioChunks(0), []);
  assert.equal(gpuSize(0), 16); assert.equal(gpuSize(6), 16); assert.equal(gpuSize(17), 32); assert.equal(gpuSize(32), 32);
  assert.equal(elements([1, 3, 4, 5]), 60);
});

await test("upload + download: the same bytes back for any length (odd float16 counts too), in bounded pieces", async () => {
  for (const n of [2, 4, 6, 10, 4096, 100_002, 1_000_000]) {
    const dev = mockDevice();
    const big = rand(n + 7, n);
    const view = big.subarray(5, 5 + n);   // a view at an odd offset (a weight inside the weights file)
    const buf = uploadBytes(dev, view, 4096);
    assert.ok(buf.size >= n && buf.size % 16 === 0);
    assert.ok(dev.stats.maxWrite <= 4096, `largest write ${dev.stats.maxWrite}`);
    const back = await downloadBytes(dev, buf, n, Uint8Array, 4096);
    assert.deepEqual(back, view);
    assert.ok(dev.stats.maxStaging <= 4096, `largest staging buffer ${dev.stats.maxStaging}`);
    assert.ok(dev.stats.buffers.filter((b) => b.usage & 1).every((b) => b.destroyed), "the staging buffer is destroyed");
  }
  const dev = mockDevice();
  const f = new Float32Array([1.5, -2, 3.25, Math.PI, -0, NaN]);
  const back = await downloadBytes(dev, uploadBytes(dev, f), f.byteLength, Float32Array);
  assert.ok(back instanceof Float32Array);
  assert.deepEqual(new Uint8Array(back.buffer), new Uint8Array(f.buffer), "bit for bit (NaN, -0)");
});

await test("gpuFeeds: CPU tensors become GPU-buffer tensors of the session's device; nothing else is touched", () => {
  const dev = mockDevice();
  const a = new T.Tensor("float32", new Float32Array([1, 2, 3]), [1, 3]);
  const w = new T.Tensor("float16", new Uint16Array([0x3c00, 0x4000, 0x4200]), [3]);
  const empty = new T.Tensor("float32", new Float32Array(0), [0]);
  const odd = new T.Tensor("string", ["x"], [1]);
  const { feeds, buffers } = gpuFeeds(T, dev, { a, w, empty, odd });
  assert.equal(buffers.length, 2);
  assert.equal(feeds.a.ort_tensor.location, "gpu-buffer"); assert.deepEqual(feeds.a.ort_tensor.dims, [1, 3]); assert.equal(feeds.a.ort_tensor.type, "float32");
  assert.equal(feeds.w.ort_tensor.location, "gpu-buffer"); assert.equal(feeds.w.ort_tensor.type, "float16");
  assert.deepEqual(new Uint16Array(feeds.w.ort_tensor.gpuBuffer.data.buffer, 0, 3), new Uint16Array([0x3c00, 0x4000, 0x4200]));
  assert.equal(feeds.empty, empty, "no bytes: as it is"); assert.equal(feeds.odd, odd, "an unknown type: as it is");
  assert.equal(a.ort_tensor.location, "cpu", "the caller's tensors stay as they were");
  const none = gpuFeeds(T, null, { a });
  assert.equal(none.feeds.a, a, "no device handle: the CPU tensors go to ORT as before"); assert.equal(none.buffers.length, 0);
});

await test("cpuTensor: a GPU output is read back to a CPU tensor and its ORT tensor released; a CPU one is returned as it is", async () => {
  const dev = mockDevice();
  const vals = new Float32Array([0.25, 0.5, 0.75, 1, 2, 3]);
  const gpuOut = new T.Tensor(OrtTensor.fromGpuBuffer(uploadBytes(dev, vals), { dataType: "float32", dims: [1, 2, 3] }));
  const r = await cpuTensor(T, dev, gpuOut);
  assert.equal(r.ort_tensor.location, "cpu"); assert.deepEqual(r.ort_tensor.dims, [1, 2, 3]);
  assert.deepEqual(r.data, vals);
  assert.equal(gpuOut.ort_tensor.disposed, true, "ORT's output tensor is released after the read-back");
  const cpu = new T.Tensor("float32", new Float32Array([1]), [1]);
  assert.equal(await cpuTensor(T, dev, cpu), cpu);
  for (const k of ["float32", "float16", "int64", "uint8", "bool"]) assert.ok(GPU_IO_TYPED[k]);
});

await test("source: ToonOut's chain never moves activations or weights through ORT's WASM heap", () => {
  const t = src("scripts/cutout/toonout-run.mjs");
  assert.match(t, /import \{ gpuFeeds, cpuTensor, GPU_IO_TYPED as TYPED \} from "\.\.\/ml\/gpu-io\.mjs"/, "one shared copy of the GPU IO and its type table");
  assert.match(t, /SEGMENT_SESSION_OPTIONS = Object\.freeze\(\{ preferredOutputLocation: "gpu-buffer" \}\)/);
  assert.match(t, /session_options: \{ \.\.\.SEGMENT_SESSION_OPTIONS \}/, "every segment session keeps its outputs on the GPU");
  assert.match(t, /up = gpuFeeds\(T, session\.device, feeds\);[\s\S]*?await session\.model\(up\.feeds\)/, "the run gets the uploaded feeds");
  assert.match(t, /vals\[k\] = await cpuTensor\(T, session\.device, out\[k\]\);[\s\S]*?releaseSession\(done1\)/, "outputs are read back before the session (and its device) goes");
  assert.match(t, /destroyAll\(up\.buffers\);[\s\S]*?releaseSession\(done1\)/, "our buffers go before the release");
  assert.match(t, /finally \{\n\s*destroyAll\(up\?\.buffers\);/, "and on any error");
  assert.match(t, /if \(up\.feeds\[k\] && up\.feeds\[k\] !== feeds\[k\]\) free\(k\);\n\s*const out = await session\.model/,
    "an activation's JS copy goes before the run when it is on the GPU and this is its last segment");
  assert.match(t, /for \(const k of last\) if \(k in vals\) free\(k\);/, "the rest after the segment, as before");
  const code = src("scripts/ml/gpu-io.mjs").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
  assert.doesNotMatch(code, /\bfoundry\.|\bgame\.|\bui\.|HEAPU8|_malloc/, "no Foundry, never ORT's heap");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
