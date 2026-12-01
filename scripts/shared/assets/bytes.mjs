// moinen-assets: hashing and stream cutting (pure, node-tested). WebCrypto digest works on whole buffers, so every blob is
// at most CHUNK_MAX bytes and hashed in one call; a big file is verified chunk by chunk as it streams in.

/** sha256 of bytes (ArrayBuffer or a view) as 64 hex chars. Needs WebCrypto (a secure context in a browser). */
export async function sha256hex(data) {
  const subtle = globalThis.crypto?.subtle;
  if ( !subtle ) throw Object.assign(new Error("WebCrypto is not available here (an insecure http:// page?)"), { code: "insecure" });
  const d = new Uint8Array(await subtle.digest("SHA-256", data));
  let s = "";
  for ( const b of d ) s += b.toString(16).padStart(2, "0");
  return s;
}

const sizeError = (msg) => Object.assign(new Error(msg), { code: "size" });
const aborted = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

/**
 * Read a byte stream that holds `parts` back to back ([{bytes, dst?}]: dst = a Uint8Array view of exactly `bytes` to fill,
 * else a fresh buffer is made). Each part is handed to `onPart(i, view)` (awaited: the stream waits while a part is hashed,
 * cached or uploaded) as soon as it is complete; onBytes(n, i) as bytes of part i arrive; onData(piece) sees every received
 * piece in order (a whole-file hash). `skip(i)` true = the part's bytes are read past without keeping them.
 * Throws code "size" when the stream holds more or fewer bytes than the parts add up to.
 * @param {ReadableStream<Uint8Array>|null} body
 */
export async function streamParts(body, parts, { onPart, onBytes, onData, skip, signal } = {}) {
  const total = parts.reduce((n, p) => n + p.bytes, 0);
  let i = 0, at = 0, cur = null, got = 0;
  const open = () => { cur = skip?.(i) ? null : (parts[i].dst ?? new Uint8Array(parts[i].bytes)); at = 0; };
  const close = async () => { if ( cur ) await onPart?.(i, cur); i++; if ( i < parts.length ) open(); };
  if ( !parts.length ) return;
  open();
  while ( i < parts.length && parts[i].bytes === 0 ) await close();
  const reader = body?.getReader?.();
  if ( !reader ) throw sizeError("no response body");
  try {
    for ( ;; ) {
      if ( signal?.aborted ) throw aborted();
      const { done, value } = await reader.read();
      if ( done ) break;
      let off = 0;
      got += value.length;
      if ( got > total ) throw sizeError(`more bytes than expected (${got} > ${total})`);
      onData?.(value);
      while ( off < value.length ) {
        const n = Math.min(value.length - off, parts[i].bytes - at);
        if ( cur ) cur.set(value.subarray(off, off + n), at);
        at += n; off += n;
        onBytes?.(n, i);
        if ( at === parts[i].bytes ) await close();
      }
    }
  } catch (e) {
    try { await reader.cancel(); } catch { /* gone */ }   // stop the transfer (an abort, a bad size, a failed onPart)
    throw e;
  } finally { try { reader.releaseLock(); } catch { /* still reading */ } }
  if ( got !== total ) throw sizeError(`incomplete: ${got} of ${total} bytes`);
}

// Incremental SHA-256 (pure JS). WebCrypto has no streaming digest, and a file above CHUNK_MAX whose manifest lists only
// the whole-file sha256 (a Hugging Face LFS oid: owner D6 pins those without downloading anything to hash them) must be
// checked while it streams in, before any of it is cached. ~250-400 MB/s in V8, well above a download.
const K256 = new Int32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/** createSha256(): {update(bytes), hex()} over any number of Uint8Array pieces. */
export function createSha256() {
  const H = new Int32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Int32Array(64);
  const tail = new Uint8Array(64);
  let tailLen = 0, total = 0, done = false;
  const block = (b, o) => {
    for ( let i = 0; i < 16; i++, o += 4 ) W[i] = (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3];
    for ( let i = 16; i < 64; i++ ) {
      const x = W[i - 15], y = W[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) | 0;
    }
    let a = H[0], bb = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
    for ( let i = 0; i < 64; i++ ) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (h + S1 + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (S0 + ((a & bb) ^ (a & c) ^ (bb & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = bb; bb = a; a = (t1 + t2) | 0;
    }
    H[0] = (H[0] + a) | 0; H[1] = (H[1] + bb) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
    H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
  };
  return {
    update(data) {
      if ( done ) throw new Error("sha256: update after hex()");
      const b = data instanceof Uint8Array ? data : new Uint8Array(data.buffer ?? data, data.byteOffset ?? 0, data.byteLength);
      let o = 0;
      total += b.length;
      if ( tailLen ) {
        const n = Math.min(64 - tailLen, b.length);
        tail.set(b.subarray(0, n), tailLen); tailLen += n; o = n;
        if ( tailLen < 64 ) return this;
        block(tail, 0); tailLen = 0;
      }
      for ( ; o + 64 <= b.length; o += 64 ) block(b, o);
      if ( o < b.length ) { tail.set(b.subarray(o), 0); tailLen = b.length - o; }
      return this;
    },
    hex() {
      if ( !done ) {
        done = true;
        const bits = total * 8;
        const pad = new Uint8Array(tailLen < 56 ? 64 : 128);
        pad.set(tail.subarray(0, tailLen));
        pad[tailLen] = 0x80;
        const hi = Math.floor(bits / 2 ** 32), lo = bits >>> 0;
        const L = pad.length;
        pad[L - 8] = hi >>> 24; pad[L - 7] = hi >>> 16; pad[L - 6] = hi >>> 8; pad[L - 5] = hi;
        pad[L - 4] = lo >>> 24; pad[L - 3] = lo >>> 16; pad[L - 2] = lo >>> 8; pad[L - 1] = lo;
        for ( let o = 0; o < L; o += 64 ) block(pad, o);
      }
      let s = "";
      for ( const w of H ) s += (w >>> 0).toString(16).padStart(8, "0");
      return s;
    }
  };
}
