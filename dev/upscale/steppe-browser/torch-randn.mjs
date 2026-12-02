// torch.randn(shape, generator=torch.Generator().manual_seed(seed)) on the CPU, in plain JS.
// Steppe's noise comes from exactly that call (steppe/sampling.py upscale_latents), so the browser can make the same
// noise as ComfyUI without shipping it. PyTorch's CPU path for a float tensor of >= 16 elements (normal_fill):
//   1. every element gets a uniform float: (mt19937() & 0xFFFFFF) * 2^-24      (at::uniform_real_distribution<float>)
//   2. blocks of 16: Box-Muller on (j, j+8): u1 = 1 - d[j], u2 = d[j+8], r = sqrt(-2 ln u1), th = 2 pi u2,
//      d[j] = r cos th, d[j+8] = r sin th
//   3. if numel % 16 != 0: the last 16 elements get 16 fresh uniforms and step 2 again.
// The AVX2 build does step 2 with float32 SLEEF maths (1 ULP); here it is double maths rounded to float32, so values
// can differ by ~1-2 float32 ULP (checked against torch in check_randn.py).

class MT19937 {
  constructor(seed) {
    this.mt = new Uint32Array(624);
    this.i = 624;
    this.mt[0] = Number(BigInt.asUintN(32, BigInt(seed)));
    for (let k = 1; k < 624; k++) {
      const p = this.mt[k - 1] ^ (this.mt[k - 1] >>> 30);
      this.mt[k] = (Math.imul(1812433253, p) + k) >>> 0;
    }
  }
  next() {
    const mt = this.mt;
    if (this.i >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.i = 0;
    }
    let y = mt[this.i++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }
}

const TWO_PI = 2 * Math.PI;
function fill16(d, o) {
  for (let j = 0; j < 8; j++) {
    const u1 = Math.fround(1 - d[o + j]);
    const u2 = d[o + j + 8];
    const r = Math.sqrt(-2 * Math.log(u1));
    const th = TWO_PI * u2;
    d[o + j] = r * Math.cos(th);
    d[o + j + 8] = r * Math.sin(th);
  }
}

/** Float32Array of `n` values identical (to ~1 ULP) to torch.randn(n, generator=manual_seed(seed)).flatten(). */
export function torchRandn(seed, n) {
  const g = new MT19937(seed);
  const d = new Float32Array(n);
  const U = 1 / 16777216;
  if (n < 16) throw new Error("torchRandn: n < 16 uses a different torch path");
  for (let i = 0; i < n; i++) d[i] = (g.next() & 0xffffff) * U;
  for (let i = 0; i + 16 <= n; i += 16) fill16(d, i);
  if (n % 16 !== 0) {
    const o = n - 16;
    for (let i = 0; i < 16; i++) d[o + i] = (g.next() & 0xffffff) * U;
    fill16(d, o);
  }
  return d;
}
