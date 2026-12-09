// UX phase 1: nothing gets overwritten unseen. Every apply of a generated image goes through here: the old path is
// kept in the document's history flag (one list per slot, last 5), the apply notification offers "Cofnij", and the
// Historia window (history-app.mjs) restores any kept version. Files are never deleted.
import { MODULE_ID, expireToast } from "./constants.mjs";
import {
  HISTORY_FLAG, HISTORY_KEYED, getProp, pushHistory, restorePlan, undoState, samePath, changedSince, inFolder, mergeHistory,
  historyChanges
} from "./history-core.mjs";
import { deletion } from "./sync/doc-write.mjs";
import { framedTokenImage, frameWanted } from "./parallax/token-frame.mjs";
import { frameFlagKey } from "./parallax/token-frame-core.mjs";
import { escapeHTML as esc } from "./ui-kit/util.mjs";

const tr = (key, data, fallback) => {
  try {
    const i = globalThis.game?.i18n;
    if (i?.has?.(key)) return data ? i.format(key, data) : i.localize(key);
  } catch { /* i18n not ready */ }
  return fallback;
};

/** The raw (stored) value of a field: `_source` when there is one (no derived data), else the document itself. */
export const fieldValue = (doc, field) => String(getProp(doc?._source ?? doc, field) ?? getProp(doc, field) ?? "");

const flagOf = (doc, key) => doc?.getFlag?.(MODULE_ID, key) ?? getProp(doc?.flags?.[MODULE_ID], key);
/** AIG-7: the slot's stored data, old array and keyed entries (the old array is read until the next write moves it). */
const storedOf = (doc, slot) => ({ legacy: flagOf(doc, `${HISTORY_FLAG}.${slot}`), keyed: flagOf(doc, `${HISTORY_KEYED}.${slot}`) });

/** Kept versions of one slot, newest first (copies; each with its storage `id`). */
export function historyOf(doc, slot) {
  const { legacy, keyed } = storedOf(doc, slot);
  return mergeHistory(legacy, keyed);
}

/** Has the document any kept version (any slot)? */
export function hasHistory(doc) {
  const slots = new Set([...Object.keys(flagOf(doc, HISTORY_FLAG) ?? {}), ...Object.keys(flagOf(doc, HISTORY_KEYED) ?? {})]);
  return [...slots].some((slot) => historyOf(doc, slot).length > 0);
}

const entryId = () => globalThis.foundry?.utils?.randomID?.(16) ?? `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
/**
 * AIG-7 (S5 keyed writes): the changes that store `next` as the slot's list: only the entries this write adds or removes,
 * never the whole list, so another page's entry written meanwhile survives. Old-array data moves to keys here.
 */
function historyUpdate(doc, slot, next) {
  const { legacy, keyed } = storedOf(doc, slot);
  return historyChanges({
    prefix: `flags.${MODULE_ID}.${HISTORY_KEYED}.${slot}`, legacyPath: `flags.${MODULE_ID}.${HISTORY_FLAG}.${slot}`,
    legacy, keyed, next, del: deletion, newId: entryId
  });
}

/**
 * Write `path` into `field` and keep the old value in the slot's history (one update). @returns {{uuid, field, slot,
 * prev, path, name}} what was done, for an undo.
 */
export async function applyWithHistory({ uuid, field = "img", slot = "portrait" }, path, { source = "", ref, frame } = {}) {
  const doc = await fromUuid(uuid);
  if (!doc) throw new Error(`Document not found: ${uuid}`);
  const prev = fieldValue(doc, field);
  const upd = { [field]: path };
  // Tokenizer frame (parallax/token-frame.mjs): the framed token carries what the token parallax needs
  const fk = frame ? frameFlagKey(field, MODULE_ID) : null;
  if (fk) upd[fk] = frame;
  if (!samePath(prev, path)) Object.assign(upd, historyUpdate(doc, slot, pushHistory(historyOf(doc, slot), { path: prev, next: path, at: Date.now(), source, ref })));
  await doc.update(upd);
  return { uuid, field, slot, prev, path, name: doc.name ?? "" };
}

/**
 * Apply one image to every target (portrait and/or token). Token targets get the Tokenizer-framed file when framing is
 * on and Tokenizer is active (parallax/token-frame.mjs; else, or on any failure, the same image). 2026-12-09:
 * `opts.tokenFrame` = the run's own frame choice (boolean, recorded at submit); missing = the actor type's choice
 * (token-frame.mjs typeFrameOn: characters framed, vehicles / challenges not). No frame = the plain picture, alpha kept.
 * @returns {object[]}
 */
export async function applyTargets(targets, path, { tokenFrame, ...opts } = {}) {
  const out = [];
  const framed = await framedFor(targets, path, tokenFrame);
  for (const t of targets ?? []) {
    const f = framed && t?.slot === "token" ? framed : null;
    out.push(await applyWithHistory(t, f ? f.path : path, f ? { ...opts, frame: f.flag } : opts));
  }
  // 2026-12-06: a token picture of Fast / Batch gets its depth map in the background (free engine only; never awaited here)
  if (out.some((a) => a.slot === "token")) {
    import("./depth/auto-token.mjs").then((m) => m.autoTokenDepth(out, path, opts.source)).catch((e) => console.warn(`${MODULE_ID} | automatic token depth`, e));
  }
  return out;
}

/** The run's Tokenizer-frame choice for applyTargets, from a run's / batch item's meta (none = the actor type's). */
export const frameOf = (meta) => (typeof meta?.tokenFrame === "boolean" ? { tokenFrame: meta.tokenFrame } : {});

/**
 * The framed token picture for these targets (one Tokenizer run for the actor's prototype and placed tokens), or null
 * (no token target, or no frame wanted for this run / actor type).
 */
async function framedFor(targets, path, choice) {
  const tok = (targets ?? []).find((t) => t?.slot === "token");
  if (!tok) return null;
  const doc = await fromUuid(tok.uuid).catch(() => null);
  const actor = doc?.documentName === "Actor" ? doc : doc?.actor ?? null;
  return actor && frameWanted(actor, choice) ? framedTokenImage(actor, path) : null;
}

/**
 * Targets whose image changed since the batch was sent (`expect` stored at submission). A missing document is not
 * "changed" here: the apply itself reports it (a permanent error).
 */
export async function changedTargets(targets) {
  const out = [];
  for (const t of targets ?? []) {
    if (t?.expect === undefined) continue;
    const doc = await fromUuid(t.uuid).catch(() => null);
    if (doc && changedSince(t.expect, fieldValue(doc, t.field))) out.push({ ...t, current: fieldValue(doc, t.field) });
  }
  return out;
}

/** Targets of a batch item: its main target plus `also` (token targets), each {uuid, field, slot, expect?}. */
export function itemTargets(target) {
  if (!target?.uuid) return [];
  const { also, ...main } = target;
  return [{ slot: "portrait", field: "img", ...main }, ...(Array.isArray(also) ? also : [])];
}

/** Current values of the targets (stored on a batch item as `expect`, for the clobber check). */
export async function snapshotTargets(targets) {
  const out = [];
  for (const t of targets ?? []) {
    const doc = await fromUuid(t.uuid).catch(() => null);
    out.push({ ...t, expect: doc ? fieldValue(doc, t.field) : "" });
  }
  return out;
}

/**
 * Undo applies: each target goes back to the version this apply replaced, only while it still shows the applied image.
 * @param {{uuid, field, slot, path}[]} applied  (`path` = the applied image)
 * @param {{ref?:string}} [o]  batch id (entries written by that batch)
 * @returns {Promise<{restored:number, changed:number, missing:number}>}
 */
export async function undoApplied(applied, { ref } = {}) {
  const r = { restored: 0, changed: 0, missing: 0 };
  for (const a of applied ?? []) {
    const doc = await fromUuid(a.uuid).catch(() => null);
    if (!doc) { r.missing++; continue; }
    const list = historyOf(doc, a.slot);
    const cur = fieldValue(doc, a.field);
    const st = undoState(list, cur, { ref, next: a.path });
    if (!st.ok) { if (st.why === "changed") r.changed++; else r.missing++; continue; }
    const plan = restorePlan(list, st.index, cur, { source: "undo" });
    await doc.update({ [a.field]: plan.path, ...historyUpdate(doc, a.slot, plan.list) });
    r.restored++;
  }
  return r;
}

/** Restore version `index` of a slot (Historia). The shown image goes into the list, so it can be restored back. */
export async function restoreVersion({ uuid, field, slot }, index) {
  const doc = await fromUuid(uuid);
  if (!doc) throw new Error(`Document not found: ${uuid}`);
  const plan = restorePlan(historyOf(doc, slot), index, fieldValue(doc, field), { source: "restore" });
  if (!plan) return null;
  await doc.update({ [field]: plan.path, ...historyUpdate(doc, slot, plan.list) });
  return plan.path;
}

/**
 * What a batch auto-apply wrote (entries with `ref` = batch id), for its "Cofnij" in the digest.
 * @param {{itemIds?:string[]}} [o]  only these items of the record (Pracownia undoes ONE target's row, R-01)
 */
export function batchApplied(rec, { itemIds } = {}) {
  const out = [];
  // bugfix H-17: a version picked from a partia is applied with the partia as its ref (pick-app), so it is undone the
  // same way as an auto-applied one (the record only reaches "done" after the pick)
  if (!rec?.id || rec.status !== "done") return out;
  const only = Array.isArray(itemIds) ? new Set(itemIds) : null;
  for (const item of rec.items ?? []) {
    if (item.meta?.apply || item.meta?.tile) continue;
    if (only && !only.has(item.id)) continue;
    for (const t of itemTargets(item.target)) {
      const doc = syncDoc(t.uuid);
      if (!doc) continue;
      const e = historyOf(doc, t.slot).find((x) => x.ref === rec.id);
      if (e?.next) out.push({ uuid: t.uuid, field: t.field, slot: t.slot, path: e.next, name: doc.name });
    }
  }
  return out;
}

/** Undo still possible for a batch, or for some of its items (the document still shows what the batch applied). */
export function canUndoBatch(rec, { itemIds } = {}) {
  return batchApplied(rec, { itemIds }).some((a) => {
    const doc = syncDoc(a.uuid);
    return doc && undoState(historyOf(doc, a.slot), fieldValue(doc, a.field), { ref: rec.id, next: a.path }).ok;
  });
}

function syncDoc(uuid) {
  try { return foundry.utils.fromUuidSync?.(uuid) ?? globalThis.fromUuidSync?.(uuid) ?? null; } catch { return null; }
}

/**
 * Undo a batch auto-apply (digest / notification: the whole batch; Pracownia: one target's items). Reports once.
 * @param {{itemIds?:string[], report?:boolean}} [o]
 */
export async function undoBatch(rec, { itemIds, report = true } = {}) {
  const r = await undoApplied(batchApplied(rec, { itemIds }), { ref: rec.id });
  if (report) reportUndo(r);
  return r;
}

/** One toast that says what an undo did. */
export function reportUndo(r) {
  if (r.restored) ui.notifications.info(tr("AIIMG.History.Undone", null, "The previous image is back."));
  if (r.changed) ui.notifications.warn(tr("AIIMG.History.UndoChanged", null, "The image has changed since then; nothing was undone. Use History to restore a version."));
  if (!r.restored && !r.changed) ui.notifications.warn(tr("AIIMG.History.UndoNone", null, "Nothing to undo."));
}

/**
 * A toast with buttons (only the buttons act; a click elsewhere just dismisses it as usual). Built up front when Foundry
 * has not rendered it yet (queued behind visible toasts), as in batch-ui clickableToast. `html` must be escaped.
 * @param {{label:string, run:Function}[]} actions
 */
export function actionToast(type, html, actions = [], { permanent = true } = {}) {
  const btns = actions.map((a, i) => `<button type="button" class="aiimg-toast-btn" data-aiimg-act="${i}">${esc(a.label)}</button>`).join(" ");
  const n = ui.notifications.notify(`${html}${btns ? ` ${btns}` : ""}`, type, { permanent, console: false });
  try {
    if (n && !n.element) {
      const li = document.createElement("li");
      li.classList.add("notification", n.type ?? type);
      if (n.permanent) li.classList.add("permanent");
      li.dataset.id = String(n.id);
      li.innerHTML = `<p>${n.message}</p> <span class="pct"></span>`;
      n.element = li;
    }
    n?.element?.classList?.add("aiimg-toast");   // notify-fix: caps width, wraps
    bindActions(n?.element, actions, n);
  } catch { /* best effort */ }
  return expireToast(n);   // bugfix H-15
}

/** Bind `[data-aiimg-act]` buttons inside a toast element; a used button removes the toast. */
export function bindActions(el, actions, note) {
  el?.querySelectorAll?.("[data-aiimg-act]").forEach((b) => b.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const a = actions[Number(b.dataset.aiimgAct)];
    if (!a) return;
    b.disabled = true;
    try { ui.notifications.remove(note); } catch { /* gone */ }
    Promise.resolve().then(() => a.run()).catch((e) => console.error(`${MODULE_ID} |`, e));
  }));
}

/**
 * "Obraz dla X zastosowany. [Cofnij] [Historia]": after every apply from the dialog, the preview or the pick window.
 * @param {object[]} applied  applyTargets() result
 */
export function notifyApplied(applied, { name = applied?.[0]?.name ?? "", sized = "" } = {}) {
  const real = (applied ?? []).filter((a) => !samePath(a.prev, a.path));
  const text = tr("AIIMG.History.Applied", { name: esc(name) }, `Image for ${esc(name)} applied.`) + (sized ? ` ${esc(sized)}` : "");
  const actions = [];
  if (real.length) {
    actions.push({ label: tr("AIIMG.History.Undo", null, "Undo"), run: async () => reportUndo(await undoApplied(real)) });
  }
  const first = applied?.[0];
  if (first) actions.push({ label: tr("AIIMG.History.Open", null, "History"), run: () => openHistoryFor(first.uuid, applied) });
  return actionToast("info", text, actions, { permanent: real.length > 0 });
}

/** Open the Historia window for a document uuid (and the placed token of the targets, if any). */
export async function openHistoryFor(uuid, targets = []) {
  const doc = await fromUuid(uuid);
  if (!doc) return null;
  const tok = (targets ?? []).find((t) => t.field === "texture.src" && t.uuid !== uuid);
  const token = tok ? await fromUuid(tok.uuid) : null;
  const { HistoryApp } = await import("./history-app.mjs");
  return HistoryApp.open(doc, { token });
}

/**
 * Bugfix H-04: documents that still show an image from `folder` (actors' portraits and prototype tokens, items, placed
 * tokens and tiles): their names, so the GM is never told to delete a folder a used image lives in.
 * @returns {string[]}
 */
export function candidateUsers(folder) {
  const out = [];
  const add = (name, ...paths) => { if (paths.some((p) => inFolder(p, folder))) out.push(String(name ?? "?")); };
  try {
    for (const a of game.actors ?? []) add(a.name, a._source?.img, a._source?.prototypeToken?.texture?.src);
    for (const i of game.items ?? []) add(i.name, i._source?.img);
    for (const sc of game.scenes ?? []) {
      for (const tk of sc.tokens ?? []) add(`${tk.name} (${sc.name})`, tk._source?.texture?.src);
      for (const tl of sc.tiles ?? []) add(`${sc.name}: Tile`, tl._source?.texture?.src);
    }
  } catch (e) { console.warn(`${MODULE_ID} | candidateUsers`, e); }
  return [...new Set(out)];
}
