// A picture file's RGBA bytes at its own size (moved out of depth/run.mjs 2026-12-03 so the cutout worker runs the same code:
// on the page it was a 40-60 ms task per upscaled portrait - drawImage + getImageData of ~25 MB - lane 20, harness
// aig-stall-prof). No Foundry, no DOM: createImageBitmap + OffscreenCanvas work on the page and in a module worker alike.

/** Blob -> {rgba, w, h} through a canvas (no colour management surprises: the canvas is sRGB, alpha unpremultiplied). */
export async function blobPixels(blob) {
  const bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: "none" });
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  const data = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  bmp.close?.();
  return { rgba: data, w: c.width, h: c.height };
}
