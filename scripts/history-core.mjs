// UX phase 1 (I-8, F1, F3): image history and the portrait / token targets. Pure rules, no Foundry: tested in
// dev/test-history.mjs. The Foundry side (flags, updates, toasts) is history.mjs.
//
// History: before an apply writes an image field, the old path is kept in a per-document flag, one list per SLOT
// ("portrait" = `img`, "token" = the token texture), newest first, at most HISTORY_MAX entries. Files stay on disk.
// An entry {path, at, source?, ref?, next?}: `path` = the image that was replaced, `next` = what replaced it (undo
// checks that the document still shows `next`), `ref` = the batch id for a batch auto-apply (undo from the digest).

export const HISTORY_MAX = 5;
export const HISTORY_FLAG = "history";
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

/** Default target: the token when opened from the token HUD, the portrait otherwise. */
export function defaultTarget(documentName, { fromToken = false } = {}) {
  return documentName === "Actor" && fromToken ? "token" : "portrait";
}

/**
 * Fields an apply writes, as [{uuid, field, slot}]. Token = the actor's prototype token, plus the placed token when the
 * dialog was opened from the token HUD. "both" = the portrait and the token (one image).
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
/** Saved-file edge of a derived token (tokens are small on the map). */
export const TOKEN_OUT_EDGE = 512;
/** Appended to the portrait's prompt when a token has no settings of its own. */
export const TOKEN_PROMPT_HINT = "Framed as a map token: head and shoulders, centred, filling a square frame, plain simple background.";

/**
 * A token sub-type with nothing saved reuses the portrait's settings, square and smaller, with a framing hint.
 * (fitConfig afterwards fits the size to the model's rules.)
 */
export function deriveTokenConfig(cfg = {}) {
  const tpl = String(cfg.promptTemplate ?? "{description}");
  const edge = Number(cfg.outMaxEdge);
  return {
    ...cfg,
    width: TOKEN_EDGE,
    height: TOKEN_EDGE,
    custom: false,
    outMaxEdge: edge > 0 ? Math.min(edge, TOKEN_OUT_EDGE) : TOKEN_OUT_EDGE,
    promptTemplate: tpl.includes(TOKEN_PROMPT_HINT) ? tpl : `${tpl.trim()} ${TOKEN_PROMPT_HINT}`.trim(),
    derivedToken: true
  };
}
