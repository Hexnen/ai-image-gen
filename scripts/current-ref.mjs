// "Obecny obraz jako wzór" (2026-11-29): the document's CURRENT image (portrait / token) sent as the subject of a run,
// first, before the type's style references. Pure logic (no Foundry globals), tested in dev/test-current-ref.mjs.
// Decisions (provisional): dev/current-ref-notes.md.

/** Purpose (ref-convert / image-cost) of the subject image: the largest one, identity needs detail. */
export const SUBJECT_PURPOSE = "max";

const VIDEO = /\.(webm|mp4|m4v|ogv|ogg|mov)$/i;
const SVG = /\.svg$/i;
/** Path without query / hash, for the extension checks. */
const bare = (src) => String(src ?? "").trim().split(/[?#]/)[0];

/**
 * Why an image cannot be the subject ("" = it can). `defaults` = the default icons of this document kind
 * (CONST.DEFAULT_TOKEN, the class's DEFAULT_ICON): nothing to keep in them.
 * @returns {""|"none"|"default"|"svg"|"video"}
 */
export function currentImageProblem(src, { defaults = [] } = {}) {
  const p = bare(src);
  if (!p) return "none";
  if (defaults.filter(Boolean).some((d) => bare(d) === p) || /^\/?icons\/svg\//i.test(p)) return "default";
  if (VIDEO.test(p)) return "video";
  if (SVG.test(p)) return "svg";
  return "";
}

/**
 * Where the current image may come from, in order, for one run target: the portrait first (B2: also for a token run,
 * the portrait is the character's newest picture), then the placed / prototype token.
 * "both" (one image for portrait + token) starts with the portrait: the richer picture.
 * @param {{documentName?:string, img?:string, prototypeToken?:{texture?:{src?:string}}}} doc
 * @param {"portrait"|"token"|"both"} target
 * @param {{texture?:{src?:string}}|null} [token]  the placed token (a retry of a run logged with one), if any
 * @returns {{src:string, slot:"portrait"|"token"}[]}
 */
export function currentImageSources(doc, target = "portrait", token = null) {
  const portrait = { src: doc?.img ?? "", slot: "portrait" };
  if (doc?.documentName !== "Actor") return [portrait];
  const tokens = [
    { src: token?.texture?.src ?? "", slot: "token" },
    { src: doc?.prototypeToken?.texture?.src ?? "", slot: "token" }
  ];
  // B2 (2026-11-30, dev/ux-character-flow.md): a token run sends the PORTRAIT first too: the token is the old picture
  // (a new portrait does not change it), so sending it redrew the old character. The token is the fallback.
  return [portrait, ...tokens];
}

/**
 * The image to send as the subject: the first usable source; none = `src` "" and why the run's own slot is unusable.
 * @returns {{src:string, slot:string, problem:""|"none"|"default"|"svg"|"video"}}
 */
export function pickCurrentImage(doc, target = "portrait", { token = null, defaults = [] } = {}) {
  const list = currentImageSources(doc, target, token);
  for (const s of list) if (!currentImageProblem(s.src, { defaults })) return { ...s, problem: "" };
  const own = list.find((s) => s.src) ?? list[0];
  return { src: "", slot: own.slot, problem: currentImageProblem(own.src, { defaults }) };
}

/**
 * The prompt with the image roles said first: image 1 = the subject (keep who it is, not its style), the other images
 * = style. `otherRefs` = how many images follow the subject(s). An empty prompt stays empty (the empty-prompt check holds).
 * `sheet` (2026-11-29, dev/charref-notes.md): the character's reference sheet goes too, right after the current image
 * (or as image 1 when the current image is not sent: `current` false).
 */
export function subjectPrompt(prompt, otherRefs = 0, { current = true, sheet = false } = {}) {
  const p = String(prompt ?? "");
  if (!p.trim()) return p;
  const n = Math.max(0, Math.floor(Number(otherRefs) || 0));
  const keep = "Keep who it is: face, build, hair, costume, colours and recognisable features";
  let head, first;
  if (current) {
    head = `Image 1 is the subject: redraw this same character. ${keep}; keep the pose unless the description asks for another one. Do not copy its art style.`;
    if (sheet) head += " Image 2 is a character reference sheet of the same character: use it to get the details right from every side; do not copy its layout, panels, labels or art style.";
    first = sheet ? 3 : 2;
  } else if (sheet) {
    head = `Image 1 is a character reference sheet of the subject: draw this same character as one picture. ${keep}. Do not copy the sheet's layout, panels, labels or art style.`;
    first = 2;
  } else return p;
  const last = first + n - 1;
  const style = n === 0 ? " Draw it in the style described below."
    : n === 1 ? ` Image ${first} is a style reference only: take the art style, linework, colouring and rendering from it, not its content.`
    : ` Images ${first}-${last} are style references only: take the art style, linework, colouring and rendering from them, not their content.`;
  return `${head}${style}

${p}`;
}
