// IEEE 754 binary16 helpers shared by the depth code (cleanup AIG-12, 2026-11-30). Pure, no imports.
// Only the decoder is shared: the three float -> half encoders (depth/da3.mjs toHalf, parallax/parallax-core.mjs toHalf,
// parallax/token-core.mjs floatToHalf / toHalfArray) round and overflow differently on purpose-or-history, so merging them
// would change output bits; they stay where they are.

/** binary16 bits -> number (subnormals, ±Infinity and NaN included). */
export function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >>> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 0x1f) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}
