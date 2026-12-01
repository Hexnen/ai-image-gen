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
 * cached or uploaded) as soon as it is complete; onBytes(n, i) as bytes of part i arrive. `skip(i)` true = the part's bytes are read past without keeping them.
 * Throws code "size" when the stream holds more or fewer bytes than the parts add up to.
 * @param {ReadableStream<Uint8Array>|null} body
 */
export async function streamParts(body, parts, { onPart, onBytes, skip, signal } = {}) {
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
