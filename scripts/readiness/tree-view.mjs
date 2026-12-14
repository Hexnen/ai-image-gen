// The character tree as markup (tree-nodes.mjs gathers, tree-core.mjs orders). One row per picture, indented under the
// picture it is made from: thumbnails, what it needs, state, price, its own buttons. All text escaped here.
import { statusPillHTML, esc } from "../ui-kit/index.mjs";
import { fmtMoney } from "../gen-rules.mjs";
import { locf as L } from "../ui-kit/util.mjs";
import { isVideoPath } from "../upscale/upscale-core.mjs";
import { KIT_OF } from "./registry.mjs";
import { exists } from "./tree-core.mjs";

const MAX_THUMBS = 8;
const CELL_SLOTS = 8;   // a table cell: up to 4 x 2 small pictures

/** The word and the pill tone of a node. */
function stateOf(n) {
  if (n.planned && n.planned.state !== "sent") {
    const s = n.planned.state;
    return { kit: s === "approval" || s === "pick" ? "pick" : s === "failed" ? "error" : "running", word: L(`AIIMG.Plan.Cell.${s}`) };
  }
  if (n.off) return { kit: "none", word: L("AIIMG.Ready.State.unwanted") };
  if (n.state === "missing" && n.optional) return { kit: "none", word: L("AIIMG.Tree.Optional") };
  if (n.state === "missing" && n.manual) return { kit: "missing", word: L("AIIMG.Ready.State.manualMissing") };
  return { kit: KIT_OF[n.state] ?? "none", word: n.detail && /\d/.test(n.detail) ? `${L(`AIIMG.Ready.State.${n.state}`)} ${n.detail}` : L(`AIIMG.Ready.State.${n.state}`) };
}

function priceOf(n) {
  if (n.off || n.planned || n.state === "ready" || n.state === "running" || n.state === "n-a" || n.manual || !n.price) return "";
  if (n.price.unknown) return L("AIIMG.Tree.PriceInWindow");
  return n.price.usd > 0 ? L("AIIMG.Kit.UpTo", { usd: fmtMoney(n.price.usd) }) : L("AIIMG.Ready.Free");
}

const thumbHTML = (path, label, focus, { tab = true } = {}) => `<button type="button" class="aiimg-tn-thumb"${tab ? "" : ' tabindex="-1"'} data-action="viewImage" data-src="${esc(path)}" data-title="${esc(label)}" aria-label="${esc(L("AIIMG.Tree.View", { what: label }))}" data-focus="${esc(focus)}">${isVideoPath(path)
  ? `<video src="${esc(path)}#t=0.1" muted playsinline preload="metadata"></video>` : `<img src="${esc(path)}" alt="" loading="lazy">`}</button>`;

/**
 * The pictures of one table cell ([{path, label}]), with the tree's own thumbnail: one bigger, several small, more than
 * fit as "+n". Not in the tab order (100 rows of them): by keyboard the pictures are viewed in the character's tree.
 */
export function cellThumbsHTML(pics, focus) {
  if (!pics.length) return "";
  const shown = pics.length > CELL_SLOTS ? CELL_SLOTS - 1 : pics.length;
  return `<div class="aiimg-rd-thumbs${pics.length > 1 ? " is-many" : ""}">${pics.slice(0, shown).map((p, i) => thumbHTML(p.path, p.label, `${focus}-${i}`, { tab: false })).join("")}${pics.length > shown ? `<span class="aiimg-tn-more">+${pics.length - shown}</span>` : ""}</div>`;
}

function thumbsHTML(n) {
  if (!n.thumbs.length) {
    const icon = n.waits.length ? "fa-solid fa-lock" : n.icon || "fa-solid fa-image";
    return `<span class="aiimg-tn-thumb is-empty" aria-hidden="true"><i class="${esc(icon)}"></i></span>`;
  }
  return thumbHTML(n.thumbs[0], n.label, `thumb-${n.key}-0`);
}

/** Further pictures of a node (expressions, style references): a small strip under its name. */
function moreHTML(n) {
  if (n.thumbs.length < 2) return "";
  const more = n.thumbs.length - 1 - MAX_THUMBS;
  return `<div class="aiimg-tn-strip">${n.thumbs.slice(1, 1 + MAX_THUMBS).map((p, i) => thumbHTML(p, n.label, `thumb-${n.key}-${i + 1}`)).join("")}${more > 0 ? `<span class="aiimg-tn-more">+${more}</span>` : ""}</div>`;
}

const btn = ({ action, label, icon, data = {}, primary = false, disabled = false, focus, tip = "" }) =>
  `<button type="button" class="aiimg-tn-btn${primary ? " is-primary" : ""}" data-action="${action}"${Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("")}${disabled ? " disabled" : ""}${tip ? ` data-tooltip="${esc(tip)}"` : ""} data-focus="${esc(focus)}"><i class="${esc(icon)}" aria-hidden="true"></i> ${esc(label)}</button>`;

function actionsHTML(n, { actorUuid, busy }) {
  const k = n.key;
  if (n.off && !n.column) return "";
  const open = (label, disabled = false) => btn({ action: "openNode", label, icon: "fa-solid fa-up-right-from-square", data: { node: k }, disabled: disabled || busy, focus: `open-${k}` });
  if (n.column) {
    const out = [];
    if (n.spec && !n.planned) {
      // never disabled for a missing description: a click before the field saved would be lost; the click says so instead
      const can = !n.waits.length;
      out.push(btn({ action: "genNode", label: L("AIIMG.Tree.Generate"), icon: "fa-solid fa-wand-magic-sparkles", data: { cell: `${actorUuid}|${k}` }, primary: true, disabled: !can || busy, focus: `gen-${k}` }));
    }
    if (n.planned) out.push(btn({ action: "pracownia", label: L("AIIMG.Tree.InPlan"), icon: "fa-solid fa-swatchbook", focus: `plan-${k}` }));
    out.push(open(L(n.manual ? "AIIMG.Tree.ByHand" : "AIIMG.Tree.Editor")));
    return out.join("");
  }
  if (k === "description") return n.typeKey ? open(L("AIIMG.Tree.TypeSettings")) : "";
  if (k === "bust") {
    const use = n.usable && n.state !== "ready" ? btn({ action: "useBust", label: L("AIIMG.Tree.UseBust"), icon: "fa-solid fa-user-check", primary: true, disabled: busy, focus: "gen-bust" }) : "";
    return use + open(L("AIIMG.Tree.Open.cutout"), n.waits.length > 0 && !n.usable);
  }
  return btn({ action: "openNode", label: L(`AIIMG.Tree.Open.${k}`), icon: "fa-solid fa-up-right-from-square", data: { node: k }, primary: n.gap && !n.waits.length, disabled: n.waits.length > 0 || n.state === "n-a" || busy, focus: `gen-${k}` });
}

/** "portrait, token, outside images: 2": what a new character sheet is made from. */
function sheetSources(roles = []) {
  const count = (r) => roles.filter((x) => x === r).length;
  return ["portrait", "token", "outside", "template", "style"].filter(count).map((r) => L(`AIIMG.Tree.From.${r}`, { n: count(r) })).join(", ");
}

function notesHTML(n, { byKey }) {
  const notes = [];
  const name = (k) => byKey.get(k)?.label ?? k;
  if (n.waits.length && !exists(n.state) && n.state !== "n-a")notes.push({ tone: "wait", icon: "fa-solid fa-lock", text: L("AIIMG.Tree.Needs", { what: n.waits.map(name).join(", ") }) });
  if (n.needsDescription) notes.push({ tone: "warn", icon: "fa-solid fa-pen", text: L("AIIMG.Tree.NeedsDescription") });
  if (n.key === "anchor" && n.source) notes.push({ text: L(n.older ? "AIIMG.Tree.FromBust" : "AIIMG.Tree.FromPortrait"), thumb: n.older ? n.source : "" });
  const sheet = byKey.get("sheet");
  if ((n.key === "portrait" || n.key === "token") && sheet?.inUse) notes.push({ text: L(sheet.sentWith[n.key] ? "AIIMG.Tree.AlsoSheet" : "AIIMG.Tree.SheetOff") });
  if (n.key === "token") notes.push({ text: L("AIIMG.Tree.TokenFrom") });
  if (n.key === "sheet") {
    const what = sheetSources(n.madeFrom);
    notes.push({ text: what ? L("AIIMG.Tree.SheetFrom", { what }) : L("AIIMG.Tree.SheetFromNotes") });
  }
  if (n.key === "pose" && n.title && n.state !== "stale" && n.state !== "error") notes.push({ text: n.title });
  if (n.key === "description") notes.push({ text: L(n.thumbs.length ? "AIIMG.Tree.StyleRefs" : "AIIMG.Tree.NoStyleRefs", { n: n.thumbs.length }) });
  if (n.state === "n-a" && n.detail && n.key === "background") notes.push({ text: L("AIIMG.Tree.NoTexture") });
  if (n.column && n.title && (n.state === "stale" || n.state === "error" || n.state === "n-a")) notes.push({ tone: n.state === "error" ? "error" : "", text: n.title });
  if (!n.column && n.state === "stale" && !n.off) notes.push({ tone: "warn", text: L("AIIMG.Tree.OldPortrait") });
  if (n.planned?.tip) notes.push({ text: n.planned.tip });
  if (n.planError) notes.push({ tone: "error", text: n.planError });
  return notes.map((x) => `<p class="aiimg-tn-note${x.tone ? ` is-${x.tone}` : ""}">${x.icon ? `<i class="${x.icon}" aria-hidden="true"></i> ` : ""}${esc(x.text)}${x.thumb ? ` <img class="aiimg-tn-mini" src="${esc(x.thumb)}" alt="">` : ""}</p>`).join("");
}

function descHTML(n, { actorUuid, description, sheetText }) {
  return `<div class="aiimg-tn-desc">
    <textarea name="desc" rows="2" data-uuid="${esc(actorUuid)}" placeholder="${esc(L("AIIMG.Ready.DescPlaceholder"))}" aria-label="${esc(n.label)}" data-focus="desc-${esc(actorUuid)}">${esc(description)}</textarea>
    ${sheetText ? btn({ action: "sheetDesc", label: L("AIIMG.Ready.FromSheet"), icon: "fa-solid fa-file-lines", data: { uuid: actorUuid }, focus: "sheetdesc", tip: sheetText.slice(0, 240) }) : ""}
  </div>`;
}

function rowHTML(n, ctx) {
  const st = stateOf(n);
  const price = priceOf(n);
  const muted = n.off || n.state === "n-a";
  return `<div class="aiimg-tn-row${n.thumbs.length ? " has-pic" : ""}${n.key === ctx.highlight ? " is-next" : ""}${n.waits.length && !exists(n.state) ? " is-locked" : ""}${muted ? " is-muted" : ""}" data-row="${esc(n.key)}" data-state="${esc(n.state)}">
    <div class="aiimg-tn-thumbs">${thumbsHTML(n)}</div>
    <div class="aiimg-tn-main">
      <h3 class="aiimg-tn-title">${esc(n.label)}</h3>
      ${notesHTML(n, ctx)}
      ${moreHTML(n)}
      ${n.key === "description" ? descHTML(n, ctx) : ""}
    </div>
    <div class="aiimg-tn-state">${statusPillHTML(st.kit, { label: st.word })}<span class="aiimg-tn-price">${esc(price)}</span></div>
    <div class="aiimg-tn-acts">${actionsHTML(n, ctx)}</div>
  </div>`;
}

/**
 * `nodes` in tree order (tree-core buildTree: each node follows its parent).
 * ctx = {actorUuid, description, sheetText, highlight, busy}
 */
export function treeHTML(nodes, ctx) {
  const full = { ...ctx, nodes, byKey: new Map(nodes.map((n) => [n.key, n])) };
  let html = `<ul class="aiimg-tree-list">`, depth = 0;
  nodes.forEach((n, i) => {
    html += `<li data-node="${esc(n.key)}">${rowHTML(n, full)}`;
    const next = nodes[i + 1]?.depth ?? 0;
    depth = n.depth;
    if (next > depth) html += `<ul>`;
    else { html += `</li>`; for (let d = depth; d > next; d--) html += `</ul></li>`; }
  });
  return `<div class="aiimg-tree" tabindex="-1">${html}</ul></div>`;
}
