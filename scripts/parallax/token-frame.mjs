// Tokenizer frame for generated tokens (Foundry side; the rules are token-frame-core.mjs). history.mjs applyTargets
// calls `framedTokenImage` for token targets: when the world setting is on, Tokenizer (vtta-tokenizer) is active and the
// user may upload files, Tokenizer's own `api.autoToken` writes the framed token next to the generated image, a live
// check compares that file with the image placed by the computed layout, and the token targets get the framed file
// plus a flag (FRAME_FLAG) that lets the token parallax move the picture UNDER an unmoved frame. Without Tokenizer, with
// the setting off, or when anything fails, the token gets the plain image exactly as before (one warning).
import { MODULE_ID } from "../constants.mjs";
import {
  TOKENIZER_ID, TOKENIZER_DEFAULTS, tokenizerLayout, frameLayout, imageRect, tokenizerKind, tokenizerFrame,
  targetFolderOf, makeFrameFlag, layoutError, layoutOk
} from "./token-frame-core.mjs";

export const FRAME_SETTING = "tokenizerFrame";
const CHECK_PX = 256;

/** Tokenizer's API when the module is active (and new enough to have autoToken), else null. */
export function tokenizerApi() {
  const m = globalThis.game?.modules?.get?.(TOKENIZER_ID);
  return m?.active && typeof m.api?.autoToken === "function" ? m.api : null;
}

const settingOn = () => { try { return game.settings.get(MODULE_ID, FRAME_SETTING) !== false; } catch { return false; } };

/** Will a token apply on this client go through Tokenizer? */
export const canFrame = () => settingOn() && !!tokenizerApi() && !!globalThis.game?.user?.can?.("FILES_UPLOAD");

/** World setting (init, from token-parallax registerTokenSettings). */
export function registerFrameSetting() {
  game.settings.register(MODULE_ID, FRAME_SETTING, {
    name: "AIIMG.TokenFrame.Setting.Name",
    hint: "AIIMG.TokenFrame.Setting.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.BooleanField({ initial: true })
  });
}

const tget = (k) => { try { return game.settings.get(TOKENIZER_ID, k); } catch { return undefined; } };

function routed(path, bust = false) {
  let p = String(path ?? "");
  if (!/^(https?:|data:|blob:)/i.test(p)) {
    p = p.replace(/^\/+/, "").split("/").map((s) => { try { return encodeURIComponent(decodeURIComponent(s)); } catch { return encodeURIComponent(s); } }).join("/");
    p = foundry.utils.getRoute(p);
  }
  return bust ? `${p}${p.includes("?") ? "&" : "?"}t=${Date.now()}` : p;
}

function loadImg(path, bust = false) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`cannot load ${path}`));
    img.src = routed(path, bust);
  });
}

function pixels(draw, n) {
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingQuality = "high";
  draw(ctx);
  return ctx.getImageData(0, 0, n, n).data;
}

/**
 * Layout + frame + live check for a file Tokenizer just wrote. @returns {Promise<{flag:object|null, check:object}>}
 * flag null = the computed layout does not match the file (do not use it).
 */
async function measure(actor, image, framed) {
  const size = Number(tget("token-size")) || TOKENIZER_DEFAULTS.size;
  const offset = Number(tget("default-token-offset") ?? TOKENIZER_DEFAULTS.offset) || 0;
  const crop = !!tget("default-crop-image");
  const [img, tok] = await Promise.all([loadImg(image), loadImg(framed, true)]);
  const map = tokenizerLayout({ iw: img.naturalWidth, ih: img.naturalHeight, size, offset, crop });
  if (!map) return { flag: null, check: { why: "layout" } };
  const framePath = tokenizerFrame(tget, { kind: tokenizerKind(actor), disposition: actor?.prototypeToken?.disposition });
  const frameImg = framePath ? await loadImg(framePath).catch(() => null) : null;
  const fmap = frameImg ? frameLayout({ fw: frameImg.naturalWidth, fh: frameImg.naturalHeight, size }) : null;
  const n = Math.max(16, Math.min(CHECK_PX, tok.naturalWidth || CHECK_PX));
  const tokPx = pixels((ctx) => ctx.drawImage(tok, 0, 0, n, n), n);
  const r = imageRect(map, n);
  const refPx = pixels((ctx) => ctx.drawImage(img, r.x, r.y, r.w, r.h), n);
  let frameA = null;
  if (frameImg && fmap) {
    const fr = imageRect(fmap, n);
    const fp = pixels((ctx) => ctx.drawImage(frameImg, fr.x, fr.y, fr.w, fr.h), n);
    frameA = new Uint8Array(n * n);
    for (let i = 0; i < frameA.length; i++) frameA[i] = fp[i * 4 + 3];
  }
  const check = layoutError(tokPx, refPx, frameA, n);
  if (!layoutOk(check)) return { flag: null, check };
  return { flag: makeFrameFlag({ src: framed, image, frame: frameImg ? framePath : "", map, fmap }), check };
}

/** Checks: replace the live check (Node tests have no images / canvas). */
export const tokenFrameTest = { measure: null };

let warned = false;
function warnOnce(key) {
  if (warned) return;
  warned = true;
  try { ui.notifications?.warn?.(game.i18n.localize(key)); } catch { /* no UI */ }
}

/**
 * Frame the token picture `path` of `actor` with Tokenizer. @returns {Promise<{path:string, flag:object}|null>} null =
 * use the plain image (no Tokenizer, setting off, no upload right, or a failure: warned once per page).
 */
export async function framedTokenImage(actor, path) {
  if (!actor || !path || !canFrame()) return null;
  try {
    const folder = targetFolderOf(path);
    const out = await tokenizerApi().autoToken(actor, {
      tokenFilename: path, updateActor: false, isWildCard: false, nameSuffix: `.${Date.now().toString(36)}`,
      ...(folder ? { targetFolder: folder } : {})
    });
    if (!out || typeof out !== "string" || out === path) throw new Error("Tokenizer wrote no file");
    const { flag, check } = await (tokenFrameTest.measure ?? measure)(actor, path, out);
    if (!flag) {
      console.warn(`${MODULE_ID} | Tokenizer frame: the framed file does not match the expected layout, plain image used`, { path, framed: out, check });
      warnOnce("AIIMG.TokenFrame.Mismatch");
      return null;
    }
    return { path: out, flag };
  } catch (e) {
    console.warn(`${MODULE_ID} | Tokenizer frame failed, plain image used`, e);
    warnOnce("AIIMG.TokenFrame.Failed");
    return null;
  }
}
