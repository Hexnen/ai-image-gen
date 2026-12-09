// Tokenizer frame for generated tokens (Foundry side; the rules are token-frame-core.mjs). history.mjs applyTargets
// calls `framedTokenImage` for token targets: when the world setting is on, Tokenizer (vtta-tokenizer) is active and the
// user may upload files, Tokenizer's own `api.autoToken` writes the framed token next to the generated image, a live
// check compares that file with the image placed by the computed layout, and the token targets get the framed file
// plus a flag (FRAME_FLAG) that lets the token parallax move the picture UNDER an unmoved frame. Without Tokenizer, with
// the setting off, or when anything fails, the token gets the plain image exactly as before (one warning).
// 2026-12-06 (owner: the framed token was softer and washed out next to the portrait): for Tokenizer's plain setup (a
// frame, no mask / texture layer / tinted frame: token-frame-core ownFramePlan) ai-gen draws the framed token itself with
// Tokenizer's layout and frame file: the picture at its own resolution, the frame without its grey glass (saved once as
// a cleared copy under ai-image-gen/_frames, which the flag names so the parallax draws back the same frame), one
// WebP encode. Other setups still go through Tokenizer's autoToken + the live check.
// 2026-12-09 (6 vehicle tokens came back in an NPC portrait frame): whether a token is framed at all is a choice per actor
// type (world setting FRAME_TYPES_SETTING, edited in the token type's settings; default actor-kind.mjs frameDefaultFor:
// characters yes, vehicles / challenges / unknown types no) and per run (the generate dialog's switch, recorded in the
// run's meta `tokenFrame`). The world setting FRAME_SETTING stays the master switch (off = never framed).
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { frameDefaultFor } from "../actor-kind.mjs";
import {
  TOKENIZER_ID, tokenizerLayout, frameLayout, imageRect, tokenizerKind, tokenizerFrame, tokenizerSettings,
  targetFolderOf, folderOf, makeFrameFlag, layoutError, layoutOk, ownFramePlan, ownFrameSize, frameParts, clearFrame,
  pixelsKey, OWN_FRAME_QUALITY
} from "./token-frame-core.mjs";

export const FRAME_SETTING = "tokenizerFrame";
const CHECK_PX = 256;

/** Tokenizer's API when the module is active (and new enough to have autoToken), else null. */
export function tokenizerApi() {
  const m = globalThis.game?.modules?.get?.(TOKENIZER_ID);
  return m?.active && typeof m.api?.autoToken === "function" ? m.api : null;
}

const settingOn = () => settingGet(FRAME_SETTING, false) !== false;

/** Will a token apply on this client go through Tokenizer? */
export const canFrame = () => settingOn() && !!tokenizerApi() && !!globalThis.game?.user?.can?.("FILES_UPLOAD");

/** World settings (init, from token-parallax registerTokenSettings). */
export function registerFrameSetting() {
  game.settings.register(MODULE_ID, FRAME_SETTING, {
    name: "AIIMG.TokenFrame.Setting.Name",
    hint: "AIIMG.TokenFrame.Setting.Hint",
    scope: "world", config: true, restricted: true,
    type: new foundry.data.fields.BooleanField({ initial: true })
  });
  // per actor type: {"<system>|Actor|<type>": boolean} (keys with "|": Foundry expands dotted keys); missing = the kind's default
  game.settings.register(MODULE_ID, FRAME_TYPES_SETTING, {
    scope: "world", config: false, type: new foundry.data.fields.ObjectField({ initial: {} })
  });
}

/** World setting: the GM's frame choice per actor type (only the types changed from their default). */
export const FRAME_TYPES_SETTING = "tokenFrameTypes";
/** The stored key of a type: the portrait type key ("invincible.Actor.vehicle"; a ".token" key counts as its actor type). */
export const frameTypeKey = (key) => String(key ?? "").replace(/\.token$/, "").replaceAll(".", "|");

/** Is a token of this type (portrait or token type key) framed when the run does not say? The GM's choice, else the kind's default. */
export function typeFrameOn(key) {
  const map = settingGet(FRAME_TYPES_SETTING, null);
  const v = map && typeof map === "object" ? map[frameTypeKey(key)] : undefined;
  return typeof v === "boolean" ? v : frameDefaultFor(key);
}

/** Save the GM's frame choice for a type (the kind's default is stored as "no choice"). One op of the world-store writer. */
export async function setTypeFrame(key, on) {
  const k = frameTypeKey(key);
  const value = !!on === frameDefaultFor(key) ? null : !!on;
  const cur = settingGet(FRAME_TYPES_SETTING, null) ?? {};
  if (value === null ? !Object.hasOwn(cur, k) : cur[k] === value) return;   // stored as it is: nothing to write
  const { worldOp, OPS } = await import("../sync/world-store.mjs");
  return worldOp(FRAME_TYPES_SETTING, "set", { k, value }, {
    local: async () => {
      const next = OPS[FRAME_TYPES_SETTING].set(structuredClone(settingGet(FRAME_TYPES_SETTING, {}) ?? {}), { k, value });
      await game.settings.set(MODULE_ID, FRAME_TYPES_SETTING, next);
      return next;
    }
  });
}

/** The actor's type key ("<system>.Actor.<type>"), "" without a type. */
export const actorTypeKey = (actor) => (actor?.type ? `${globalThis.game?.system?.id ?? ""}.Actor.${actor.type}` : "");

/**
 * Does this apply want the frame? `choice` = the run's own (boolean, the generate dialog / a batch item's meta); anything
 * else = the actor type's (typeFrameOn; an actor without a type: framed, as before). Tokenizer itself, the master setting
 * and the upload right are checked by canFrame.
 */
export function frameWanted(actor, choice) {
  if (typeof choice === "boolean") return choice;
  const key = actorTypeKey(actor);
  return key ? typeFrameOn(key) : true;
}

const tget = (k) => settingGet(k, undefined, TOKENIZER_ID);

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
  const { size, offset, crop } = tokenizerSettings(tget);
  const [img, tok] = await Promise.all([loadImg(image), loadImg(framed, true)]);
  const map = tokenizerLayout({ iw: img.naturalWidth, ih: img.naturalHeight, size, offset, crop });
  if (!map) return { flag: null, check: { why: "layout" } };
  const framePath = tokenizerFrame(tget, whoOf(actor));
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

/** Who the frame is chosen for (Tokenizer's actor kind + disposition). */
const whoOf = (actor) => ({ kind: tokenizerKind(actor), disposition: actor?.prototypeToken?.disposition });

/** Cleared copies of frame files already saved this page: frame path -> Promise<{path, frame: canvas, mask: canvas}>. */
const cleared = new Map();

/** The frame file without its glass (saved once per frame look) + its clip mask, both at the frame's own size. */
function clearedFrame(framePath) {
  if (!cleared.has(framePath)) {
    const job = (async () => {
      const img = await loadImg(framePath);
      const w = img.naturalWidth, h = img.naturalHeight;
      const frame = new OffscreenCanvas(w, h);
      const g = frame.getContext("2d", { willReadFrequently: true });
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, w, h).data;
      const c = clearFrame(px, frameParts(px, w, h));
      g.putImageData(new ImageData(c.frame, w, h), 0, 0);
      const mask = new OffscreenCanvas(w, h);
      mask.getContext("2d").putImageData(new ImageData(c.mask, w, h), 0, 0);
      const { saveImageBlobEx, slug } = await import("../save-image.mjs");
      const stem = `${slug(framePath.split("/").pop().replace(/\.[a-z0-9]+$/i, ""), "frame")}-${pixelsKey(px)}-clear`;
      const { path } = await saveImageBlobEx(await frame.convertToBlob({ type: "image/png" }), {
        dir: `${DATA_ROOT}/_frames`, name: stem, exactName: true, ifExists: "reuse", passthrough: true
      });
      return { path, frame, mask, w, h };
    })();
    cleared.set(framePath, job);
    job.catch(() => cleared.delete(framePath));
  }
  return cleared.get(framePath);
}

/**
 * The framed token drawn by ai-gen (plan = ownFramePlan): colour layer + picture clipped to the frame, the cleared frame
 * on top, at the picture's own resolution; saved next to the picture. @returns {Promise<{path:string, flag:object}>}
 */
async function ownFramed(actor, image, plan) {
  const [img, fr] = await Promise.all([loadImg(image), clearedFrame(plan.frame)]);
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const map = tokenizerLayout({ iw, ih, size: plan.size, offset: plan.offset, crop: plan.crop });
  const fmap = frameLayout({ fw: fr.w, fh: fr.h, size: plan.size });
  if (!map || !fmap) throw new Error("no layout for this picture");
  const n = ownFrameSize(map, iw, ih, plan.size);
  const c = new OffscreenCanvas(n, n);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  const r = imageRect(map, n), f = imageRect(fmap, n);
  if (plan.color) { g.fillStyle = plan.color; g.fillRect(0, 0, n, n); }
  g.drawImage(img, r.x, r.y, r.w, r.h);
  g.globalCompositeOperation = "destination-in";
  g.drawImage(fr.mask, f.x, f.y, f.w, f.h);
  g.globalCompositeOperation = "source-over";
  g.drawImage(fr.frame, f.x, f.y, f.w, f.h);
  const blob = await c.convertToBlob({ type: "image/webp", quality: OWN_FRAME_QUALITY });
  if (blob?.type !== "image/webp") throw new Error("this browser cannot encode WebP");
  const { saveImageBlobEx } = await import("../save-image.mjs");
  const dir = folderOf(image) || undefined;
  const { path } = await saveImageBlobEx(blob, { dir, name: `${actor?.name ?? "token"} token framed`, passthrough: true });
  return { path, flag: makeFrameFlag({ src: path, image, frame: fr.path, map, fmap }) };
}

/** Checks: replace the live check / ai-gen's own drawing (Node tests have no images / canvas). */
export const tokenFrameTest = { measure: null, own: null };

let warned = false;
function warnOnce(key) {
  if (warned) return;
  warned = true;
  try { ui.notifications?.warn?.(game.i18n.localize(key)); } catch { /* no UI */ }
}

/**
 * Frame the token picture `path` of `actor` with Tokenizer's frame (drawn by ai-gen for the plain setup, else by
 * Tokenizer itself). @returns {Promise<{path:string, flag:object}|null>} null =
 * use the plain image (no Tokenizer, setting off, no upload right, or a failure: warned once per page).
 */
export async function framedTokenImage(actor, path) {
  if (!actor || !path || !canFrame()) return null;
  try {
    const plan = ownFramePlan(tget, whoOf(actor));
    if (plan) return await (tokenFrameTest.own ?? ownFramed)(actor, path, plan);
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
