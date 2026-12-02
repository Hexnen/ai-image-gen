// The parallax ray search, ONE implementation for every parallax renderer (2026-12-02, map-parallax dedup): the portrait
// window (parallax-gl.mjs FS), the token filter (token-core.mjs TOKEN_FS) and Moinen's Map Parallax (through
// api.parallaxLib) build their GLSL march from `marchGlsl`, and the CPU twins (parallax-core.mjs marchRay, map-parallax's
// marchHeight) run `firstSurface`. Pure: no imports, no Foundry, no DOM.
//
// The search: a view ray crosses the heights from `top` down to `bottom` in n linear steps; the first step height hh whose
// surface reaches it (height(pos(hh)) >= hh) is the hit, then `bisect` bisections between it and the step above refine it.
// The first surface met wins, so a near edge occludes the far side. No hit = `bottom`; a hit at the first step = `top`.
// The last step is `bottom` exactly and "hit or not" is a flag, never the sign of the hit height (2026-12-02, Map Parallax
// "circle at the viewport centre"): with bottom 0 a GPU computing top - (top - bottom) * n / n through a rounded 1 / n put the
// last step a hair below 0, and the old test `hit < 0` took that hit for "no hit" - a floor met only at the last step (few
// steps: the pixels near the camera axis) read the bottom instead, in rings of the step counts that are not powers of two.

/**
 * CPU twin of the GLSL march. `heightAt(hh)` = the surface height read where the ray is at height hh.
 * @returns {{h: number, hit: number, hitH: number}} h = the height found; hit = the first step height that hit (-1 none);
 *   hitH = the height read there
 */
export function firstSurface(heightAt, top, bottom, n, bisect = 6) {
  let hPrev = top, hit = -1, hitH = 0, found = false;
  for (let i = 0; i <= n; i++) {
    const hh = i >= n ? bottom : top - ((top - bottom) * i) / n;
    const hv = heightAt(hh);
    if (hv >= hh) { hit = hh; hitH = hv; found = true; break; }
    hPrev = hh;
  }
  if (!found) return { h: bottom, hit, hitH };
  if (hit >= top) return { h: top, hit, hitH };
  let lo = hit, hi = hPrev; // heightAt(lo) >= lo (inside), heightAt(hi) < hi (above)
  for (let k = 0; k < bisect; k++) {
    const m = 0.5 * (lo + hi);
    if (heightAt(m) >= m) lo = m; else hi = m;
  }
  return { h: 0.5 * (lo + hi), hit, hitH };
}

const glslInt = (v, name) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 1024) throw new Error(`marchGlsl: ${name} must be an integer 0..1024`);
  return n;
};
const glslName = (v, name) => {
  if (!/^[A-Za-z_]\w*$/.test(String(v))) throw new Error(`marchGlsl: bad ${name} "${v}"`);
  return String(v);
};

/**
 * GLSL source of the march as one function (the common subset of GLSL ES 1.0 and 3.00: constant loop bounds, no texture
 * reads of its own):
 *     float NAME(PARAMS, float top, float bottom, float n, out float hit, out float hitH)
 * returns the height found; `hit` = the first step height that hit (-1.0: none), `hitH` = the height read there.
 *   name      the function's name (default "march")
 *   params    its leading parameters, GLSL text, e.g. "vec2 uv" ("" = none)
 *   at(h)     the ray's sample position at height h: GLSL expression text built from the expression text h, e.g.
 *             (h) => `at(uv, ${h})` (it may use `params` and anything declared before the function)
 *   height    the name of a declared `float height(<position>)` function (default "H")
 *   maxSteps  the loop's constant bound (n is clamped to it by the loop)
 *   bisect    the number of bisections
 * Declare `height` and whatever `at` uses BEFORE inserting this text.
 */
export function marchGlsl({ name = "march", params = "", at, height = "H", maxSteps = 64, bisect = 6 } = {}) {
  if (typeof at !== "function") throw new Error("marchGlsl: at(h) is required");
  const fn = glslName(name, "name"), H = glslName(height, "height"), max = glslInt(maxSteps, "maxSteps"), bi = glslInt(bisect, "bisect");
  const lead = String(params ?? "").trim();
  return `float ${fn}(${lead ? `${lead}, ` : ""}float top, float bottom, float n, out float hit, out float hitH){
  float hPrev = top;
  hit = -1.0; hitH = 0.0;
  bool found = false;
  for (int i = 0; i <= ${max}; i++) {
    float fi = float(i);
    if (fi > n) break;
    float hh = fi >= n ? bottom : top - (top - bottom) * fi / n;
    float hv = ${H}(${at("hh")});
    if (hv >= hh) { hit = hh; hitH = hv; found = true; break; }
    hPrev = hh;
  }
  if (!found) return bottom;
  if (hit >= top) return top;
  float lo = hit, hi = hPrev;
  for (int k = 0; k < ${bi}; k++) { float m = 0.5 * (lo + hi); if (${H}(${at("m")}) >= m) lo = m; else hi = m; }
  return 0.5 * (lo + hi);
}`;
}
