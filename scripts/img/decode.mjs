// A picture file's RGBA bytes at its own size (moved out of depth/run.mjs 2026-12-03 so the cutout worker runs the same code:
// on the page it was a 40-60 ms task per upscaled portrait - drawImage + getImageData of ~25 MB - lane 20, harness
// aig-stall-prof). No Foundry, no DOM: createImageBitmap + OffscreenCanvas work on the page and in a module worker alike.

/**
 * Blob -> {rgba, w, h} through a canvas (no colour management surprises: the canvas is sRGB, alpha unpremultiplied).
 * `maxSide` (2026-12-04, scene maps): read it at most that long on its longer side (the browser's decoder scales it, "high"
 * quality; {srcW, srcH} = the file's own size). 0 / none = its own size.
 */
export async function blobPixels(blob, { maxSide = 0 } = {}) {
  let bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const srcW = bmp.width, srcH = bmp.height, m = Math.round(Number(maxSide) || 0);
  if (m > 0 && Math.max(srcW, srcH) > m) {
    const s = m / Math.max(srcW, srcH);
    const small = await createImageBitmap(bmp, { premultiplyAlpha: "none", colorSpaceConversion: "none", resizeWidth: Math.max(1, Math.round(srcW * s)), resizeHeight: Math.max(1, Math.round(srcH * s)), resizeQuality: "high" });
    bmp.close?.();
    bmp = small;
  }
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  bmp.close?.();
  return { rgba: data, w: c.width, h: c.height, srcW, srcH };
}
