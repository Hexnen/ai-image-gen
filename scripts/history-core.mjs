// UX phase 1 (I-8, F1, F3): image history and the portrait / token targets. Pure rules, no Foundry: tested in
// dev/test-history.mjs. The Foundry side (flags, updates, toasts) is history.mjs.
//
// History: before an apply writes an image field, the old path is kept in a per-document flag, one list per SLOT
// ("portrait" = `img`, "token" = the token texture), newest first, at most HISTORY_MAX entries. Files stay on disk.
// An entry {path, at, source?, ref?, next?}: `path` = the image that was replaced, `next` = what replaced it (undo
// checks that the document still shows `next`), `ref` = the batch id for a batch auto-apply (undo from the digest).

import { diffPaths, plain } from "./shared/sync/doc-write.mjs";
import { LEGACY_TOKEN_PROMPT_HINT, TOKEN_PROMPT_HINTS, tokenHintFor } from "./actor-kind.mjs";

export const HISTORY_MAX = 5;
/** The old storage: one ARRAY per slot, written whole (AIG-7: two pages writing at once lost one page's entry). Read only. */
export const HISTORY_FLAG = "history";
/**
 * AIG-7 (owner 2026-12-02, moinen-sync S5 keyed writes): `historyById.<slot>.<entryId>` = entry. A write sends only the
 * keys it adds or removes (library diffPaths), so two pages applying to the same document at once both keep their entry.
 */
export const HISTORY_KEYED = "historyById";
export const SLOTS = Object.freeze(["portrait", "token"]);

/** Fields per slot. A placed token (TokenDocument) keeps its picture in `texture.src`. */
export const FIELD = Object.freeze({ portrait: "img", token: "prototypeToken.texture.src", placedToken: "texture.src" });

/** Read a dot path without Foundry (getProperty). */
export function getProp(obj, path) {
  let cur = obj;
  for (const k of String(path).split(".")) {
    if (cur == null) return undefined;
    cur = cur[k];
  }
  return cur;
}

/**
 * Comparable form of an image path: no origin, no query/hash, no leading "/", URI-decoded. "" for nothing.
 * Foundry stores Data paths relative ("ai-image-gen/x.webp"); a route or a full URL of the same file is the same image.
 */
export function normPath(p) {
  let s = String(p ?? "").trim();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, "").replace(/[?#].*$/, "").replace(/^\/+/, "");
  try { s = decodeURIComponent(s); } catch { /* keep as is */ }
  return s;
}

export const samePath = (a, b) => normPath(a) === normPath(b);

/** Bugfix H-04: is `path` a file inside `folder` (any depth)? Both compared in normPath form. */
export function inFolder(path, folder) {
  const p = normPath(path), f = normPath(folder).replace(/\/+$/, "");
  return !!p && !!f && p.startsWith(`${f}/`);
}

/**
 * Keep `entry.path` (the image being replaced) at the front of the list. Nothing to keep (empty path) or no change
 * (path equals `entry.next`) leaves the list as it is. The same path already in the list moves to the front (no
 * duplicates). Trimmed to `max`.
 * @returns {object[]} a new list
 */
export function pushHistory(list, entry = {}, max = HISTORY_MAX) {
  const cur = Array.isArray(list) ? list.filter((e) => e && normPath(e.path)) : [];
  const path = String(entry.path ?? "");
  if (!normPath(path)) return cur.slice(0, max);
  if (entry.next !== undefined && samePath(path, entry.next)) return cur.slice(0, max);
  const e = { path, at: Number(entry.at) || Date.now() };
  if (entry.source) e.source = String(entry.source);
  if (entry.ref) e.ref = String(entry.ref);
  if (entry.next) e.next = String(entry.next);
  return [e, ...cur.filter((x) => !samePath(x.path, path))].slice(0, max);
}

/**
 * Restore entry `index`: the document gets its `path`, the entry leaves the list and the image shown now goes to the
 * front (so a restore can itself be undone from the list).
 * @returns {{path:string, list:object[]}|null}
 */
export function restorePlan(list, index, current, { at = Date.now(), source = "restore", max = HISTORY_MAX } = {}) {
  const arr = Array.isArray(list) ? list : [];
  const e = arr[index];
  if (!e || !normPath(e.path)) return null;
  const rest = arr.filter((_, i) => i !== index);
  return { path: e.path, list: pushHistory(rest, { path: current, next: e.path, at, source }, max) };
}

/**
 * The entry an undo goes back to: the newest one written by this apply (`ref` = batch id and/or `next` = the applied
 * path). -1 when there is none.
 */
export function findUndo(list, { ref, next } = {}) {
  const arr = Array.isArray(list) ? list : [];
  return arr.findIndex((e) => e && (ref === undefined || e.ref === ref) && (next === undefined || samePath(e.next, next)));
}

/**
 * Can this apply be undone right now? Only while the document still shows the applied image: a later change (by the
 * GM or another apply) is never silently reverted.
 * @returns {{ok:boolean, index:number, why?:"none"|"changed"}}
 */
export function undoState(list, current, { ref, next } = {}) {
  const index = findUndo(list, { ref, next });
  if (index < 0) return { ok: false, index, why: "none" };
  const applied = next ?? list[index].next;
  if (applied !== undefined && !samePath(applied, current)) return { ok: false, index, why: "changed" };
  return { ok: true, index };
}

/**
 * Clobber check for a batch result: did the image change since submission? `expected` undefined = the record is older
 * than this check (no information): not changed.
 */
export function changedSince(expected, current) {
  if (expected === undefined || expected === null) return false;
  return !samePath(expected, current);
}

// ---------- targets: portrait / token / both ----------

export const TARGETS = Object.freeze(["portrait", "token", "both"]);

/** What the dialog offers: actors get Portret / Token / Oba, everything else only its image. */
export function targetChoices(documentName) {
  return documentName === "Actor" ? [...TARGETS] : ["portrait"];
}

/** Default target: the token when opened with a placed token (a retry of a run logged with one), the portrait otherwise. */
export function defaultTarget(documentName, { fromToken = false } = {}) {
  return documentName === "Actor" && fromToken ? "token" : "portrait";
}

/**
 * Fields an apply writes, as [{uuid, field, slot}]. Token = the actor's prototype token, plus the placed token when the
 * dialog was opened with one (a retry of a run logged with a placed token). "both" = the portrait and the token (one image).
 */
export function resolveTargets(target, { uuid, documentName, tokenUuid } = {}) {
  const portrait = { uuid, field: FIELD.portrait, slot: "portrait" };
  if (documentName !== "Actor" || !TARGETS.includes(target) || target === "portrait") return [portrait];
  const token = [{ uuid, field: FIELD.token, slot: "token" }];
  if (tokenUuid) token.push({ uuid: tokenUuid, field: FIELD.placedToken, slot: "token" });
  return target === "token" ? token : [portrait, ...token];
}

/**
 * Bugfix H-01: where a retry ("Ponów") of a failed run goes. A batch item knows its targets (`item.target` + `also`);
 * a Teraz run's log entry carries `target` / `tokenUuid` (older entries only the type key: a token sub-type key means
 * the token). @returns {{target:string|null, tokenUuid:string}} target null = the dialog's default.
 */
export function retryTarget({ item, typeKey, target, tokenUuid } = {}) {
  const t = item?.target;
  if (t && typeof t === "object") {
    const all = [t, ...(Array.isArray(t.also) ? t.also : [])].filter((x) => x && typeof x === "object");
    const slots = new Set(all.map((x) => x.slot ?? (x.field === FIELD.portrait ? "portrait" : "token")));
    const placed = all.find((x) => x.field === FIELD.placedToken)?.uuid ?? "";
    const tg = slots.has("token") ? (slots.has("portrait") ? "both" : "token") : "portrait";
    return { target: tg, tokenUuid: String(placed) };
  }
  if (TARGETS.includes(target)) return { target, tokenUuid: target !== "portrait" ? String(tokenUuid ?? "") : "" };
  if (isTokenKey(typeKey)) return { target: "token", tokenUuid: String(tokenUuid ?? "") };
  return { target: null, tokenUuid: "" };
}

/** The slot word a run's targets add up to ("portrait" | "token" | "both"), and the placed token among them. */
export function targetOfList(targets) {
  const list = Array.isArray(targets) ? targets : [];
  if (!list.length) return { target: "", tokenUuid: "" };
  const r = retryTarget({ item: { target: { ...list[0], also: list.slice(1) } } });
  return { target: r.target, tokenUuid: r.tokenUuid };
}

// ---------- the token's image type ----------

const TOKEN_SUFFIX = ".token";
const ACTOR_KEY = /^[^.]+\.Actor\.[^.]+$/;

/** "invincible.Actor.npc" -> "invincible.Actor.npc.token" (only actor types have a token sub-type). */
export const tokenKeyOf = (key) => (ACTOR_KEY.test(String(key ?? "")) ? `${key}${TOKEN_SUFFIX}` : null);
export const isTokenKey = (key) => ACTOR_KEY.test(String(key ?? "").slice(0, -TOKEN_SUFFIX.length)) && String(key).endsWith(TOKEN_SUFFIX);
export const portraitKeyOf = (key) => (isTokenKey(key) ? String(key).slice(0, -TOKEN_SUFFIX.length) : key);

/** Config key a run uses: token runs use the token sub-type, "both" uses the portrait's (one image for both). */
export const configKeyFor = (key, target) => (target === "token" ? tokenKeyOf(key) ?? key : key);

/** Generation size of a derived token (square, the cheapest size every image model takes). */
export const TOKEN_EDGE = 1024;
/** Saved-file edge of a derived token. 2026-12-06 (owner: tokens looked soft next to the portrait): 512 -> 1024, the
 *  generation size, so a token keeps its detail when zoomed in / hovered and a framed token has the pixels to draw from. */
export const TOKEN_OUT_EDGE = 1024;
/** Lowest WebP/JPEG quality of a derived token (2026-12-06: 0.85 visibly smeared small faces; 0.95 ~ 45 dB vs its source). */
export const TOKEN_OUT_QUALITY = 0.95;
/** Appended to the portrait's prompt when a token has no settings of its own: a character's (head and shoulders). 2026-12-09:
 *  the hint follows the actor type (actor-kind.mjs tokenHintFor: things get the whole subject); this stays the character one. */
export const TOKEN_PROMPT_HINT = LEGACY_TOKEN_PROMPT_HINT;

/**
 * A token sub-type with nothing saved reuses the portrait's settings, square and smaller, with a framing hint that fits
 * the actor type of `key` (the token or portrait type key; none = the character hint, as before).
 * (fitConfig afterwards fits the size to the model's rules.)
 */
export function deriveTokenConfig(cfg = {}, key = "") {
  const tpl = String(cfg.promptTemplate ?? "{description}");
  const hint = key ? tokenHintFor(key) : TOKEN_PROMPT_HINT;
  const edge = Number(cfg.outMaxEdge);
  return {
    ...cfg,
    width: TOKEN_EDGE,
    height: TOKEN_EDGE,
    custom: false,
    outMaxEdge: edge > 0 ? Math.min(edge, TOKEN_OUT_EDGE) : TOKEN_OUT_EDGE,
    outQuality: Math.max(Number(cfg.outQuality) || 0, TOKEN_OUT_QUALITY),
    // a portrait template already carrying a token hint (any kind) gets no second one
    promptTemplate: Object.values(TOKEN_PROMPT_HINTS).some((h) => tpl.includes(h)) ? tpl : `${tpl.trim()} ${hint}`.trim(),
    derivedToken: true
  };
}

// ---------- AIG-7: keyed storage (S5) ----------

const fnv = (t) => {
  let h = 2166136261;
  for (const ch of String(t ?? "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
};

/**
 * Id of an entry from the old array: the same on every page (from its content), so two pages migrating the same list at
 * once write the same keys and nothing doubles.
 */
export const legacyEntryId = (e) => `l${fnv(`${e?.path ?? ""}|${e?.at ?? ""}|${e?.ref ?? ""}|${e?.next ?? ""}|${e?.source ?? ""}`)}`;

const okEntry = (e) => !!e && typeof e === "object" && !!normPath(e.path);
const byNewest = (a, b) => (Number(b.at) || 0) - (Number(a.at) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The slot's list as the UI sees it: keyed entries plus old-array entries not migrated yet, newest first, one per path,
 * at most `max`. Every entry carries its `id` (the key it is stored under).
 * @param {object[]|undefined} legacy  the old array of the slot
 * @param {object|undefined} keyed     `historyById.<slot>`
 */
export function mergeHistory(legacy, keyed, max = HISTORY_MAX) {
  const all = [];
  if (plain(keyed)) for (const [id, e] of Object.entries(keyed)) if (okEntry(e)) all.push({ ...e, id });
  const have = new Set(all.map((e) => e.id));
  if (Array.isArray(legacy)) for (const e of legacy) if (okEntry(e) && !have.has(legacyEntryId(e))) all.push({ ...e, id: legacyEntryId(e) });
  all.sort(byNewest);
  const out = [];
  for (const e of all) if (!out.some((x) => samePath(x.path, e.path))) out.push(e);
  return out.slice(0, max);
}

/**
 * The update that stores `next` (a list from pushHistory / restorePlan over mergeHistory's list) for one slot: only the
 * entries that are new or gone travel (another page's new entry, absent from this page's copy, is left alone); old-array
 * entries kept in `next` move to their keys and the old array is dropped in the same update. A new entry (no id) gets
 * `newId()` and an `at` above every kept entry (the list order is the `at` order).
 * @param {{prefix:string, legacyPath:string, legacy?:object[], keyed?:object, next:object[], del:Function, newId:Function}} o
 *   prefix = `flags.<module>.historyById.<slot>`, legacyPath = `flags.<module>.history.<slot>`
 * @returns {object} dotted-path changes ({} = nothing to write)
 */
export function historyChanges({ prefix, legacyPath, legacy, keyed, next, del, newId }) {
  const list = Array.isArray(next) ? next.filter(okEntry) : [];
  const top = Math.max(0, ...list.filter((e) => e.id).map((e) => Number(e.at) || 0));
  const obj = {};
  for (const e of list) {
    const { id, ...v } = e;
    if (id) { obj[id] = v; continue; }
    obj[newId()] = { ...v, at: Math.max(Number(v.at) || 0, top + 1) };
  }
  const stored = {};
  if (plain(keyed)) for (const [id, e] of Object.entries(keyed)) if (e != null) stored[id] = e;
  const upd = diffPaths(prefix, stored, obj, del);
  if (Array.isArray(legacy)) upd[legacyPath] = del();
  return upd;
}
