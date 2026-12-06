// Tokenizer frame over the token parallax: the pure rules (no Foundry, no DOM; tested in dev/test-token-frame.mjs).
//
// When ai-gen applies a token image and the Tokenizer module (vtta-tokenizer, a soft dependency) is active, the picture
// goes through Tokenizer's own `api.autoToken` (its mask, frame, offset, size and save type): the token shows the
// framed file Tokenizer wrote. The parallax filter then needs three things the framed file alone does not give:
// - the DEPTH of the picture inside, in the framed token's own uv: the map belongs to the unframed image, so the filter
//   samples it through Tokenizer's layout (`tokenizerLayout`, an axis-aligned scale + shift, token uv -> image uv);
// - the picture UNDER the frame (a shifted read near the edge would otherwise pick up frame pixels): the unframed image;
// - the frame's alpha, so the frame is drawn back ABOVE the moved picture, unmoved (`frameLayout` maps token uv to the
//   frame file's uv).
// These are kept in a flag next to the texture (prototype token and placed tokens); the flag counts only while the
// token still shows the framed file it was made for (`frameFor`).
//
// The layout copies Tokenizer 5.x (Layer.fromImage, View.addImageLayer, Layer.redraw): the layer canvas is a square of
// W = max(1000, token size, image width, image height) px, the image is fitted in it (contain, or cover with "crop"),
// centred; a non-zero offset o (Tokenizer's default -35 for a 400 px token) shifts the layer by -W·o/size and scales it
// by (W - 2·|W·o/size|) / W; the view draws the layer canvas over the whole token. The frame layer is the same without
// the offset. A live check (`layoutError`) compares the written file with the image placed by this layout before the
// flag is stored: a Tokenizer version that places it differently gives a framed token without the parallax flag.

export const TOKENIZER_ID = "vtta-tokenizer";
export const FRAME_FLAG = "tokenFrame";
export const FRAME_FLAG_VERSION = 1;
/** Tokenizer 5.x defaults (its settings `token-size`, `default-token-offset`). */
export const TOKENIZER_DEFAULTS = Object.freeze({ size: 400, offset: -35, crop: false });
/** Mean colour difference (0..1) above which the computed layout does not match the written file. */
export const LAYOUT_MAX_ERROR = 0.06;
/** Fewest compared pixels (share of the token) for the check to count. */
export const LAYOUT_MIN_SHARE = 0.05;

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);

/**
 * Token uv -> image uv of a layer Tokenizer placed: {ax, bx, ay, by} with imageU = tokenU·ax + bx, imageV = tokenV·ay
 * + by. `iw`/`ih` = the image's natural size, `size` = Tokenizer's token size, `offset` = its offset (0 = none), `crop`
 * = its "crop image" setting. null for a size it could not place.
 */
export function tokenizerLayout({ iw, ih, size = TOKENIZER_DEFAULTS.size, offset = TOKENIZER_DEFAULTS.offset, crop = false } = {}) {
  iw = num(iw, 0); ih = num(ih, 0); size = num(size, TOKENIZER_DEFAULTS.size); offset = num(offset, 0);
  if (!(iw > 0 && ih > 0 && size > 0)) return null;
  const W = Math.max(1000, size, iw, ih);
  // Layer.fromImage: `direction` true = fit to the width
  const direction = crop ? ih > iw : ih < iw;
  const sw = direction ? W : W * (iw / ih);
  const sh = direction ? W * (ih / iw) : W;
  const ox = (W - sw) / 2, oy = (W - sh) / 2;
  // View.addImageLayer: position {x: offset, y: offset}, only when both are non-zero
  let pos = 0, s = 1;
  if (offset) {
    const up = W * (offset / size);
    pos = -up;
    s = (W - Math.abs(up) * 2) / W;
  }
  if (!(s > 0)) return null;
  // layer px X = pos + s·(ox + u_img·sw); token u = X / W
  return { ax: W / (s * sw), bx: -(pos + s * ox) / (s * sw), ay: W / (s * sh), by: -(pos + s * oy) / (s * sh) };
}

/** Token uv -> frame-file uv (the frame layer: same fit, no offset). */
export const frameLayout = ({ fw, fh, size = TOKENIZER_DEFAULTS.size } = {}) => tokenizerLayout({ iw: fw, ih: fh, size, offset: 0, crop: false });

/** Apply a layout to a token uv. */
export const mapUv = (m, u, v) => ({ x: u * m.ax + m.bx, y: v * m.ay + m.by });

/**
 * Token px rectangle the whole image covers ({x, y, w, h} in a token of `n` px): where to draw the image to place it
 * as Tokenizer did (the live check).
 */
export function imageRect(m, n) {
  return { x: (-m.bx / m.ax) * n, y: (-m.by / m.ay) * n, w: n / m.ax, h: n / m.ay };
}

/** Tokenizer's actor kind (its getActorType): "pc" for `character` / `pc` actors (unless a sub-type says npc), else "npc". */
export function tokenizerKind(actor) {
  if (["character", "pc"].includes(actor?.type)) return actor?.system?.subtype?.type === "npc" ? "npc" : "pc";
  return "npc";
}

/** Tokenizer's DirectoryPicker string ("[data] path") -> a Data path, or "" for other sources (S3, Forge) / nothing. */
export function pickerDataPath(str) {
  const s = String(str ?? "").trim();
  if (!s) return "";
  const m = /^\[(.+?)\]\s*(.*)$/u.exec(s);
  if (!m) return s.replace(/^\/+|\/+$/g, "");
  return m[1] === "data" ? m[2].trim().replace(/^\/+|\/+$/g, "") : "";
}

/**
 * The frame Tokenizer's automatic run adds (its _setTokenFrame without a chosen file): pc = the pc frame (or the tint
 * frame), npc = by disposition (hostile / neutral+friendly) or the tint frame. `get(key)` reads a Tokenizer setting.
 * "" = no frame (frames off, or a frame outside Data).
 */
export function tokenizerFrame(get, { kind = "npc", disposition = -1 } = {}) {
  if (!get("add-frame-default")) return "";
  const tint = !!get("frame-tint");
  let raw;
  if (kind === "pc") raw = tint ? get("default-frame-tint") : get("default-frame-pc");
  else if (tint) raw = get("default-frame-tint");
  else raw = [0, 1].includes(parseInt(disposition)) ? get("default-frame-neutral") : get("default-frame-npc");
  return pickerDataPath(String(raw ?? "").replace(/^\/|\/$/g, ""));
}

/** Folder of a Data path, as Tokenizer's `targetFolder` ("[data] dir"); "" when the path has no folder. */
export function targetFolderOf(path) {
  const p = String(path ?? "").split(/[?#]/)[0].replace(/\\/g, "/");
  const i = p.lastIndexOf("/");
  if (i <= 0 || /^[a-z][a-z0-9+.-]*:/i.test(p)) return "";
  return `[data] ${p.slice(0, i)}`;
}

/** Where the flag lives next to an image field: prototype token or placed token. null for other fields. */
export function frameFlagKey(field, moduleId) {
  if (field === "prototypeToken.texture.src") return `prototypeToken.flags.${moduleId}.${FRAME_FLAG}`;
  if (field === "texture.src") return `flags.${moduleId}.${FRAME_FLAG}`;
  return null;
}

const finite4 = (m) => !!m && ["ax", "bx", "ay", "by"].every((k) => Number.isFinite(m[k])) && m.ax > 0 && m.ay > 0;

/** The flag a framed apply stores. */
export function makeFrameFlag({ src, image, frame = "", map, fmap = null }) {
  return {
    v: FRAME_FLAG_VERSION, src: String(src), image: String(image), frame: frame ? String(frame) : "",
    map: { ax: map.ax, bx: map.bx, ay: map.ay, by: map.by },
    fmap: frame && fmap ? { ax: fmap.ax, bx: fmap.bx, ay: fmap.ay, by: fmap.by } : null
  };
}

const normPath = (p) => {
  let s = String(p ?? "").trim().replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/^\/+/, "");
  try { s = decodeURIComponent(s); } catch { /* keep */ }
  return s;
};

/**
 * The flag, when it still belongs to the token's current picture `src` and is complete; else null (stale after an
 * undo or another image, damaged, or from a future version).
 */
export function frameFor(flag, src) {
  if (!flag || typeof flag !== "object" || flag.v !== FRAME_FLAG_VERSION) return null;
  if (!normPath(flag.src) || normPath(flag.src) !== normPath(src) || !normPath(flag.image)) return null;
  if (!finite4(flag.map)) return null;
  const frame = normPath(flag.frame) && finite4(flag.fmap) ? String(flag.frame) : "";
  return { src: String(flag.src), image: String(flag.image), frame, map: { ...flag.map }, fmap: frame ? { ...flag.fmap } : null };
}

/** The picture whose depth map serves a token's parallax: a Tokenizer-framed token's (frame record `fr`, frameFor) map belongs
 *  to the unframed picture the framed file was made from; any other token's to its own file `src`. */
export const depthImage = (fr, src) => (fr ? fr.image : String(src ?? ""));

/** The same for a token or prototype token's data (its flag + texture), e.g. an actor's prototype token. */
export const tokenDepthImage = (tok, moduleId) => {
  const src = String(tok?.texture?.src ?? "");
  let fr = null;
  try { fr = frameFor(tok?.flags?.[moduleId]?.[FRAME_FLAG], src); } catch { fr = null; }
  return depthImage(fr, src);
};

/** Short signature of a frame record (a view is rebuilt when it changes). */
export const frameSig = (fr) => (fr ? `${normPath(fr.image)}|${normPath(fr.frame)}|${[fr.map.ax, fr.map.bx, fr.map.ay, fr.map.by].map((x) => x.toFixed(5)).join(",")}` : "");

/**
 * The live check: mean colour difference (0..1) between the written token `tok` and the image placed by the layout
 * `ref` (both RGBA bytes, n×n), over pixels that are opaque in both and not under the frame (`frameA` bytes, alpha per
 * pixel, or null). @returns {{error:number, share:number}} share = compared pixels / all pixels
 */
export function layoutError(tok, ref, frameA, n) {
  let sum = 0, cnt = 0;
  const total = n * n;
  for (let i = 0; i < total; i++) {
    const o = i * 4;
    if (tok[o + 3] < 250 || ref[o + 3] < 250) continue;
    if (frameA && frameA[i] > 5) continue;
    sum += Math.abs(tok[o] - ref[o]) + Math.abs(tok[o + 1] - ref[o + 1]) + Math.abs(tok[o + 2] - ref[o + 2]);
    cnt++;
  }
  return { error: cnt ? sum / (cnt * 3 * 255) : 1, share: total ? cnt / total : 0 };
}

/** Does a live check pass? */
export const layoutOk = (r) => !!r && r.share >= LAYOUT_MIN_SHARE && r.error <= LAYOUT_MAX_ERROR;
