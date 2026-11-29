// "Karta postaci" (character reference sheet, 2026-11-29): the pure parts (no Foundry globals, node-testable in
// dev/test-charref.mjs). Per image type (Ustawienia > zakładka "Karta postaci"): the main prompt, the template sheet
// (layout to follow), the aspect and whether the type's style references go too. Per actor (flag): the sheet in use,
// its versions, the outside images and which of portrait / token go in. Decisions (provisional): dev/charref-notes.md.

/** Flag key on the actor: flags.<module>.charRef */
export const CHARREF_FLAG = "charRef";
/** Outside images kept on one actor (uploaded / dropped / pasted / picked). */
export const MAX_EXTERNAL = 6;
/** Versions kept in the actor's list (the files themselves are never deleted). */
export const MAX_VERSIONS = 6;
/** Max length of the GM's notes for one character. */
export const MAX_NOTES = 2000;

/**
 * ref-convert purposes of the images of a sheet run: the character images carry identity (largest), the template only
 * a layout (medium). The finished sheet sent later as a reference is a subject ("max", like the current image).
 */
export const PURPOSE = Object.freeze({ subject: "max", template: "detail", sheet: "max" });

/** Aspects offered for the sheet, and the size asked for (fitted to the model afterwards). */
export const ASPECTS = Object.freeze({
  landscape: { width: 1536, height: 1024 },
  square: { width: 1024, height: 1024 },
  portrait: { width: 1024, height: 1536 }
});

/**
 * Longer side of the finished sheet when it goes as a reference to later generations (setting "charRef.sendSize").
 * OpenAI rules only (planRef `edge`): standard = the usual 512 px subject ladder; sharp = up to 1536 px, which OpenAI sees
 * halved (a 1536×1024 sheet at 768×512, its 1536-token cap) instead of 512×341. Gemini always gets up to 1536 px.
 */
export const SEND_SIZES = Object.freeze({ standard: 512, sharp: 1536 });
/** The send edge (px) of a setting value; unknown = the default. */
export const sendEdge = (size) => SEND_SIZES[size] ?? SEND_SIZES[DEFAULT_SEND_SIZE];
const DEFAULT_SEND_SIZE = "sharp";

/** The default main prompt ({name}, {description}, {type} like the Image tab's template). Sent in English. */
export const DEFAULT_CHARREF_PROMPT = "Character reference sheet of {name}: {description}. "
  + "Full-body turnaround in a neutral standing pose: front, three-quarter, side and back views, all the same height and scale. "
  + "Add a head close-up with three expressions and a row of colour swatches for skin, hair and costume. "
  + "Clean plain light background, even lighting, the same character, proportions and costume in every view, "
  + "no text except short view labels.";

export const DEFAULT_CHARREF = Object.freeze({
  prompt: DEFAULT_CHARREF_PROMPT,
  template: "",
  aspect: "landscape",
  styleRefs: true,
  sendSize: DEFAULT_SEND_SIZE
});

/** A Data path (like the type's references): no URLs, drive letters, `//` or `..`. "" = none. */
export function cleanPath(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > 512 || /[\u0000-\u001f\u007f]/.test(s)) return "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) || /^[\\/]{2}/.test(s) || s.split(/[\\/]/).includes("..")) return "";
  return s;
}

/** Type settings (cfg.charRef) within range; old saves without them get the defaults. */
export function normalizeCharRefSettings(x, base = DEFAULT_CHARREF) {
  const o = x && typeof x === "object" ? x : {};
  const b = base && typeof base === "object" ? { ...DEFAULT_CHARREF, ...base } : DEFAULT_CHARREF;
  const prompt = typeof o.prompt === "string" ? o.prompt.slice(0, 4000) : b.prompt;
  return {
    prompt: prompt.trim() ? prompt : DEFAULT_CHARREF_PROMPT,
    template: o.template === undefined ? cleanPath(b.template) : cleanPath(o.template),
    aspect: ASPECTS[o.aspect] ? o.aspect : ASPECTS[b.aspect] ? b.aspect : "landscape",
    styleRefs: o.styleRefs === undefined ? b.styleRefs !== false : !!o.styleRefs,
    sendSize: SEND_SIZES[o.sendSize] ? o.sendSize : SEND_SIZES[b.sendSize] ? b.sendSize : DEFAULT_SEND_SIZE
  };
}

/** Size asked for an aspect (fitted to the model by fitConfig). */
export const sheetSize = (aspect) => ({ ...(ASPECTS[aspect] ?? ASPECTS.landscape) });

/** The actor's flag within range: {path, versions[], inputs[], usePortrait, useToken, use, notes}. */
export function normalizeState(flag) {
  const f = flag && typeof flag === "object" ? flag : {};
  const versions = [];
  for (const v of Array.isArray(f.versions) ? f.versions : []) {
    const path = cleanPath(v?.path);
    if (!path || versions.some((x) => x.path === path)) continue;
    versions.push({ path, at: Number(v.at) || 0, ...(Number(v.cost) > 0 ? { cost: Number(v.cost) } : {}), ...(v.model ? { model: String(v.model).slice(0, 80) } : {}) });
    if (versions.length >= MAX_VERSIONS) break;
  }
  const inputs = [];
  for (const i of Array.isArray(f.inputs) ? f.inputs : []) {
    const path = cleanPath(i?.path);
    if (!path || inputs.some((x) => x.path === path)) continue;
    inputs.push({ path, name: String(i?.name ?? "").slice(0, 120), on: i?.on !== false });
    if (inputs.length >= MAX_EXTERNAL) break;
  }
  const path = cleanPath(f.path);
  return {
    path,
    versions,
    inputs,
    usePortrait: f.usePortrait !== false,
    useToken: !!f.useToken,
    use: f.use !== false,
    notes: typeof f.notes === "string" ? f.notes.slice(0, MAX_NOTES) : ""
  };
}

/** A new finished sheet: it becomes the one in use and goes first in the versions (oldest dropped past the max). */
export function addVersion(state, entry) {
  const s = normalizeState(state);
  const path = cleanPath(entry?.path);
  if (!path) return s;
  const v = { path, at: Number(entry.at) || Date.now(), ...(Number(entry.cost) > 0 ? { cost: Number(entry.cost) } : {}), ...(entry.model ? { model: String(entry.model) } : {}) };
  return { ...s, path, versions: [v, ...s.versions.filter((x) => x.path !== path)].slice(0, MAX_VERSIONS) };
}

/** Use another version (must be in the list). */
export function useVersion(state, path) {
  const s = normalizeState(state);
  return s.versions.some((v) => v.path === path) ? { ...s, path } : s;
}

/** Take a version off the list (the file stays); the one in use moves to the next newest, or none. */
export function removeVersion(state, path) {
  const s = normalizeState(state);
  const versions = s.versions.filter((v) => v.path !== path);
  return { ...s, versions, path: s.path === path ? versions[0]?.path ?? "" : s.path };
}

/** Add outside images (paths); past the max they are refused. @returns {{state, refused:number}} */
export function addInputs(state, list) {
  const s = normalizeState(state);
  const inputs = [...s.inputs];
  let refused = 0;
  for (const i of list ?? []) {
    const path = cleanPath(i?.path);
    if (!path || inputs.some((x) => x.path === path)) continue;
    if (inputs.length >= MAX_EXTERNAL) { refused++; continue; }
    inputs.push({ path, name: String(i?.name ?? "").slice(0, 120), on: true });
  }
  return { state: { ...s, inputs }, refused };
}

export function removeInput(state, path) {
  const s = normalizeState(state);
  return { ...s, inputs: s.inputs.filter((i) => i.path !== path) };
}

export function toggleInput(state, path, on) {
  const s = normalizeState(state);
  return { ...s, inputs: s.inputs.map((i) => (i.path === path ? { ...i, on: !!on } : i)) };
}

/**
 * Images of one sheet run, in the order sent, with their roles: the character first (portrait, token, outside images:
 * image 1 = the main identity), then the template (layout only), then the type's style references.
 * `portrait`/`token` = usable paths ("" = not sent). @returns {{path, role:"subject"|"template"|"style", purpose}[]}
 */
export function planImages({ portrait = "", token = "", inputs = [], template = "", styleRefs = [] } = {}) {
  const out = [];
  const add = (path, role, purpose) => { if (path && !out.some((x) => x.path === path)) out.push({ path, role, purpose }); };
  add(portrait, "subject", PURPOSE.subject);
  add(token, "subject", PURPOSE.subject);
  for (const i of inputs) if (i?.on !== false) add(i?.path, "subject", PURPOSE.subject);
  add(template, "template", PURPOSE.template);
  for (const p of styleRefs ?? []) add(p, "style", "");
  return out;
}

const range = (a, b) => (a === b ? `Image ${a}` : `Images ${a}-${b}`);
const verb = (a, b) => (a === b ? "is" : "are");

/**
 * The image roles, said before the main prompt (like current-ref's subjectPrompt). Counts come from planImages.
 * An empty main prompt stays empty (the run is then blocked).
 */
export function charRefPrompt(prompt, { subjects = 0, template = false, styles = 0 } = {}) {
  const p = String(prompt ?? "");
  if (!p.trim()) return p;
  const parts = [];
  let n = 1;
  if (subjects > 0) {
    const a = n, b = n + subjects - 1;
    parts.push(`${range(a, b)} ${verb(a, b)} the character. Keep who it is exactly: face, build, hair, costume, colours and recognisable features`
      + (subjects > 1 ? `; combine them, and where they disagree follow image ${a}.` : ".")
      + " Do not copy the art style of these images.");
    n = b + 1;
  }
  if (template) {
    parts.push(`Image ${n} is a layout template only: copy its layout, arrangement of views, framing, labels and background, `
      + "not the character or the art style drawn in it.");
    n += 1;
  }
  if (styles > 0) {
    const a = n, b = n + styles - 1;
    parts.push(`${range(a, b)} ${verb(a, b)} ${a === b ? "a style reference" : "style references"} only: take the art style, linework, colouring and rendering from ${a === b ? "it" : "them"}, not ${a === b ? "its" : "their"} content.`);
  }
  return parts.length ? `${parts.join(" ")}\n\n${p}` : p;
}

/** Counts for charRefPrompt from a plan. */
export function roleCounts(plan) {
  return {
    subjects: plan.filter((x) => x.role === "subject").length,
    template: plan.some((x) => x.role === "template"),
    styles: plan.filter((x) => x.role === "style").length
  };
}

/**
 * Why the run cannot start ("" = it can): no main prompt, nothing of the character and no notes to draw from, too many
 * images for the model, no key.
 */
export function runBlocker({ prompt = "", subjects = 0, notes = "", total = 0, max = 16, hasKey = true } = {}) {
  if (!hasKey) return "noKey";
  if (!String(prompt).trim()) return "noPrompt";
  if (subjects < 1 && !String(notes).trim()) return "noSubject";
  if (total > max) return "tooMany";
  return "";
}

/** Folder of one actor's sheets: <root>/_charref/<system>/<actor-slug>-<id> (inputs in /inputs). */
export function charRefDir(root, system, actor, slug) {
  return `${root}/_charref/${slug(system, "core")}/${slug(actor?.name ?? "", "actor")}-${slug(actor?.id ?? "", "id")}`;
}
