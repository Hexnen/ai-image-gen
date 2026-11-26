// Owner decision 27: the call log files (Data/ai-image-gen/_log/*.json) are served by Foundry to anyone who knows the URL,
// so they never hold the GM's words. An entry's `prompt` and `description` are split off before a month file is written
// and kept in the BROWSER of the GM who made the call (localStorage), the same way batch secrets are kept
// (batch/secrets.mjs, bugfix H-06). The file keeps only `localOnly: true`, so another browser / GM can say honestly
// that the prompt exists but lives elsewhere.
//
// The log folder is shared by every world of this Foundry Data folder, so the store is NOT per world (one per browser
// origin, like the log itself). Texts are stored once (prompts repeat a lot: a depth-map prompt is the same every time).
//
// Pure part (splitEntry, stripEntries, store ops on a plain object) is tested in dev/test-log-secrets.mjs; the store
// needs only `localStorage`.
import { MODULE_ID } from "./constants.mjs";

/** Entry fields that never go into a log file. */
export const LOG_SECRET_FIELDS = Object.freeze(["prompt", "description"]);
/** Public marker: this entry had a prompt / description, kept only in the browser that made the call. */
export const LOCAL_FLAG = "localOnly";

export const STORE_KEY = `${MODULE_ID}.logSecrets`;
const EMPTY = () => ({ v: 1, texts: [], ids: {} });

const has = (v) => v !== undefined && v !== null && v !== "";

/** One entry without its secrets (a copy) and the secrets (null when it had none). */
export function splitEntry(e) {
  if (!e || typeof e !== "object") return { pub: e, secret: null };
  const pub = { ...e };
  const sec = {};
  for (const f of LOG_SECRET_FIELDS) {
    if (has(e[f])) sec[f] = e[f];
    delete pub[f];
  }
  const secret = Object.keys(sec).length ? sec : null;
  if (secret) pub[LOCAL_FLAG] = true;
  return { pub, secret };
}

/** True when an entry (as read from a file) still carries a secret field. */
export const carriesSecret = (e) => !!e && typeof e === "object" && LOG_SECRET_FIELDS.some((f) => f in e);

/**
 * Entries without their secrets (copies; the input is not changed) and the secrets per entry id.
 * @returns {{arr:object[], secrets:Object<string,object>, changed:boolean}}
 */
export function stripEntries(arr) {
  if (!Array.isArray(arr)) return { arr, secrets: {}, changed: false };
  const secrets = {};
  let changed = false;
  const out = arr.map((e) => {
    if (!carriesSecret(e)) return e;
    changed = true;
    const { pub, secret } = splitEntry(e);
    if (secret && e.id) secrets[e.id] = secret;
    return pub;
  });
  return { arr: out, secrets, changed };
}

// ---------------------------------------------------------------------------------------------- the store (pure ops)

/** Normalise whatever was read (old / broken values become an empty store). */
export function normStore(s) {
  if (!s || typeof s !== "object" || !Array.isArray(s.texts) || !s.ids || typeof s.ids !== "object") return EMPTY();
  return { v: 1, texts: s.texts.map(String), ids: { ...s.ids } };
}

/** Add secrets ({id: {prompt?, description?}}) to a store object (returned as a new object; texts kept once). */
export function addToStore(store, secrets, now = Date.now()) {
  const s = normStore(store);
  const index = new Map(s.texts.map((t, i) => [t, i]));
  const ref = (t) => {
    const k = String(t);
    if (!index.has(k)) { index.set(k, s.texts.length); s.texts.push(k); }
    return index.get(k);
  };
  for (const [id, sec] of Object.entries(secrets ?? {})) {
    if (!id || !sec) continue;
    const cur = s.ids[id] ?? {};
    const rec = { ...cur, at: Number(cur.at) || now };
    if (has(sec.prompt)) rec.p = ref(sec.prompt);
    if (has(sec.description)) rec.d = ref(sec.description);
    if (rec.p !== undefined || rec.d !== undefined) s.ids[id] = rec;
  }
  return s;
}

/** The secrets of one entry id from a store object, or null. */
export function lookup(store, id) {
  const r = store?.ids?.[id];
  if (!r) return null;
  const out = {};
  if (Number.isInteger(r.p) && store.texts[r.p] !== undefined) out.prompt = store.texts[r.p];
  if (Number.isInteger(r.d) && store.texts[r.d] !== undefined) out.description = store.texts[r.d];
  return Object.keys(out).length ? out : null;
}

/** Remove ids (null = all) and drop texts nothing points at any more. */
export function removeFromStore(store, ids = null) {
  const s = normStore(store);
  if (ids === null) return EMPTY();
  for (const id of ids) delete s.ids[id];
  return compact(s);
}

/** Drop the `n` oldest ids (quota fallback) and unused texts. */
export function dropOldest(store, n) {
  const s = normStore(store);
  const old = Object.entries(s.ids).sort((a, b) => (Number(a[1].at) || 0) - (Number(b[1].at) || 0)).slice(0, n).map(([id]) => id);
  for (const id of old) delete s.ids[id];
  return compact(s);
}

/** Renumber texts so only used ones stay. */
export function compact(store) {
  const s = normStore(store);
  const texts = [];
  const map = new Map();
  const re = (i) => {
    if (!Number.isInteger(i) || s.texts[i] === undefined) return undefined;
    if (!map.has(i)) { map.set(i, texts.length); texts.push(s.texts[i]); }
    return map.get(i);
  };
  const ids = {};
  for (const [id, r] of Object.entries(s.ids)) {
    const n = { at: r.at };
    const p = re(r.p); const d = re(r.d);
    if (p !== undefined) n.p = p;
    if (d !== undefined) n.d = d;
    if (p !== undefined || d !== undefined) ids[id] = n;
  }
  return { v: 1, texts, ids };
}

/** Put an entry's secrets back from the store (a copy; entries that already have them, or none stored, are kept as is). */
export function withSecrets(e, store) {
  if (!e || typeof e !== "object" || !e.id) return e;
  const sec = lookup(store, e.id);
  if (!sec) return e;
  const out = { ...e };
  for (const f of LOG_SECRET_FIELDS) if (!has(out[f]) && has(sec[f])) out[f] = sec[f];
  return out;
}

// ---------------------------------------------------------------------------------------------- the browser store

let cache = null;

export function readStore() {
  if (cache) return cache;
  try { cache = normStore(JSON.parse(globalThis.localStorage?.getItem(STORE_KEY) ?? "null")); }
  catch { cache = EMPTY(); }
  return cache;
}

function writeStore(s) {
  try {
    if (!globalThis.localStorage) return false;
    globalThis.localStorage.setItem(STORE_KEY, JSON.stringify(s));
    cache = s;
    return true;
  } catch (e) {
    console.warn(`${MODULE_ID} | log secrets: this browser's storage refused the write`, e);
    return false;
  }
}

/** Test hook: forget the in-memory copy (the next read goes to localStorage). */
export function resetStoreCache() { cache = null; }

/**
 * Keep secrets in this browser. Returns true only when they are really stored (the caller may then strip a file).
 * On a full storage, the oldest prompts give way (a quarter at a time) until the new ones fit; the ones being saved now
 * are never the ones dropped.
 */
export function saveLogSecrets(secrets, now = Date.now()) {
  if (!secrets || !Object.keys(secrets).length) return true;
  let next = addToStore(readStore(), secrets, now);
  if (writeStore(next)) return true;
  const keep = new Set(Object.keys(secrets));
  for (let i = 0; i < 6; i++) {
    const others = Object.keys(next.ids).filter((id) => !keep.has(id));
    if (!others.length) break;
    const pruned = dropOldest({ ...next, ids: Object.fromEntries(others.map((id) => [id, next.ids[id]])) }, Math.ceil(others.length / 4));
    next = addToStore(pruned, secrets, now);
    if (writeStore(next)) { console.warn(`${MODULE_ID} | log secrets: storage full, the oldest prompts were dropped from this browser`); return true; }
  }
  return false;
}

export const logSecretOf = (id) => lookup(readStore(), id);
export const restoreEntry = (e) => withSecrets(e, readStore());
export function forgetLogSecrets(ids = null) { return writeStore(removeFromStore(readStore(), ids)); }
