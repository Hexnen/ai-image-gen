// Tensors in and out of ONNX Runtime Web's WebGPU device WITHOUT its WASM heap (2026-12-03, owner: "Tak, zbadaj" after a
// ToonOut cutout pushed the renderer to ~6.5 GB). No Foundry, no DOM: works in the model worker (ml/model-worker.mjs) and on
// the page.
//
// Why: a CPU tensor fed to a WebGPU session is first copied into ORT's WASM heap (wasm-core-impl prepareInputOutputTensor:
// _malloc + HEAPU8.set), and a CPU output is read back into that heap before it is copied out to JS. The heap grows to the
// biggest run it has seen and never shrinks while the realm lives. ToonOut's last segments move ~1 GB in and ~1 GB out at
// 1024² (segment 149: in 960 MB, out 960 MB), so the heap went 874 -> 2890 MB in the last three segments and stayed there
// (dev-shared/harness/suites/aig-toonout-mem.mjs, lane 20). Uploaded by us into a GPU buffer of the session's device
// (Tensor.fromGpuBuffer) and read back from the GPU output (preferredOutputLocation "gpu-buffer") in bounded chunks, the
// bytes never enter the heap: the same kernels on the same values, so the same result.
//
// Chunks: one writeBuffer / one staging buffer of at most GPU_IO_CHUNK bytes at a time, so a 1 GB tensor never needs a 1 GB
// mapping in the renderer and the GPU process at once.

/** Largest single upload write / read-back staging buffer (bytes). */
export const GPU_IO_CHUNK = 32 * 2 ** 20;

/** Typed array of an ORT tensor type (float16 as raw Uint16 bits); null = not moved through the GPU by us. */
export const GPU_IO_TYPED = Object.freeze({
  float32: Float32Array, float16: Uint16Array, int32: Int32Array, uint32: Uint32Array, int64: BigInt64Array,
  uint8: Uint8Array, int8: Int8Array, bool: Uint8Array
});

/** A GPU buffer's size for `n` bytes of tensor data (WebGPU copies want multiples of 4; ORT's own buffers use 16). */
export const gpuSize = (n) => Math.max(16, Math.ceil(n / 16) * 16);

/**
 * The byte ranges of moving `n` bytes in pieces of at most `chunk` (pure). Every piece but the last is a multiple of 4
 * (WebGPU offsets); `len` is the real byte count, `pad` the count rounded up to 4 (what a WebGPU copy moves).
 * @returns {{off: number, len: number, pad: number}[]}
 */
export function ioChunks(n, chunk = GPU_IO_CHUNK) {
  const step = Math.max(4, Math.floor(chunk / 4) * 4);
  const out = [];
  for (let off = 0; off < n; off += step) {
    const len = Math.min(step, n - off);
    out.push({ off, len, pad: Math.ceil(len / 4) * 4 });
  }
  return out;
}

const USAGE = () => ({ STORAGE: 0x80, COPY_SRC: 0x04, COPY_DST: 0x08, MAP_READ: 0x01, ...(globalThis.GPUBufferUsage ?? {}) });

/**
 * A GPU buffer on `device` holding the bytes of `data` (a typed array; may be a view into a bigger buffer), written in
 * chunks of at most `chunk` bytes. The caller destroys it.
 */
export function uploadBytes(device, data, chunk = GPU_IO_CHUNK) {
  const U = USAGE();
  const n = data.byteLength;
  const buf = device.createBuffer({ size: gpuSize(n), usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
  const bytes = new Uint8Array(data.buffer, data.byteOffset, n);
  for (const { off, len, pad } of ioChunks(n, chunk)) {
    if (pad === len) device.queue.writeBuffer(buf, off, bytes.buffer, bytes.byteOffset + off, len);
    else { const tail = new Uint8Array(pad); tail.set(bytes.subarray(off, off + len)); device.queue.writeBuffer(buf, off, tail); }
  }
  return buf;
}

/**
 * The first `n` bytes of a GPU buffer (size >= n rounded up to 4) into a new `Typed` array, read back in chunks through one
 * staging buffer. `Typed` = the array type of the result (n must be a multiple of its element size).
 */
export async function downloadBytes(device, src, n, Typed = Uint8Array, chunk = GPU_IO_CHUNK) {
  const U = USAGE();
  const out = new Typed(n / Typed.BYTES_PER_ELEMENT);
  const dst = new Uint8Array(out.buffer);
  const parts = ioChunks(n, chunk);
  if (!parts.length) return out;
  const staging = device.createBuffer({ size: parts[0].pad, usage: U.MAP_READ | U.COPY_DST });
  try {
    for (const { off, len, pad } of parts) {
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(src, off, staging, 0, pad);
      device.queue.submit([enc.finish()]);
      await staging.mapAsync(globalThis.GPUMapMode?.READ ?? 1, 0, pad);
      dst.set(new Uint8Array(staging.getMappedRange(0, pad), 0, len), off);
      staging.unmap();
    }
  } finally { staging.destroy(); }
  return out;
}

/** Elements of a tensor shape. */
export const elements = (dims) => dims.reduce((a, b) => a * Number(b), 1);

/**
 * Feeds for a WebGPU session run without ORT's WASM heap: every CPU tensor of `feeds` (transformers.js Tensors, `T` = the
 * library) with bytes and a known type is uploaded to a GPU buffer of `device`; others pass through as they are.
 * @returns {{feeds: object, buffers: GPUBuffer[]}}  the run's feeds; the buffers to destroy after the run
 */
export function gpuFeeds(T, device, feeds) {
  const out = {}, buffers = [];
  const OrtTensor = Object.values(feeds).find((t) => t?.ort_tensor)?.ort_tensor?.constructor;
  for (const [k, t] of Object.entries(feeds)) {
    const ot = t?.ort_tensor;
    const data = ot?.location === "cpu" ? ot.cpuData : null;
    if (!device || !OrtTensor?.fromGpuBuffer || !data?.byteLength || !GPU_IO_TYPED[ot.type]) { out[k] = t; continue; }
    const buf = uploadBytes(device, data);
    buffers.push(buf);
    out[k] = new T.Tensor(OrtTensor.fromGpuBuffer(buf, { dataType: ot.type, dims: ot.dims }));
  }
  return { feeds: out, buffers };
}

/**
 * A session output -> a CPU transformers.js Tensor; a GPU output (preferredOutputLocation "gpu-buffer") is read back in
 * chunks and its ORT tensor released. A CPU output (e.g. an empty one) is returned as it is.
 */
export async function cpuTensor(T, device, t) {
  const ot = t?.ort_tensor;
  if (ot?.location !== "gpu-buffer") return t;
  const Typed = GPU_IO_TYPED[ot.type];
  if (!Typed || !device) { await ot.getData(true); return t; }   // ORT's own read-back (whole), still outside the heap
  try {
    const data = await downloadBytes(device, ot.gpuBuffer, elements(ot.dims) * Typed.BYTES_PER_ELEMENT, Typed);
    return new T.Tensor(ot.type, data, ot.dims);
  } finally { ot.dispose(); }
}
