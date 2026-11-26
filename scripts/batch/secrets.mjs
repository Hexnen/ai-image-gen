// Bugfix H-06: the GM's words never go into a batch record. A record lives in a WORLD setting (`batch.<n>`), and Foundry
// sends every world setting to every client, players included. So an item's typed description / prompt
// (`meta.description`) and a module's private data (`meta.secret`) are split off before a record is written and kept in
// the sending GM's BROWSER (localStorage, per world), like the Gotowość plans and the typed descriptions
// (owner decisions 2 and 3). What a record keeps is what any GM needs to receive and apply the result: target, type,
// name, apply handler, payload (a module's payload must hold no secrets: api.submitImageBatch says so).
//
// Trade-off (documented in dev/ux-review/bugfix-fixes.md): only the browser that sent a partia knows its descriptions.
// Another GM (or another browser) still receives and applies the results; it only lacks the description (the call
// log keeps prompts only in the sending browser too, decision 27; a module's handler gets `secret: null` and must fall back).
//
// Pure part (splitSecrets, stripRecord, secretsStore ops) is tested in dev/test-batch-secrets.mjs; the store needs
// only `localStorage` and `game.world.id`.
import { MODULE_ID } from "../constants.mjs";

/** Item meta fields that never go into the world setting. */
export const SECRET_META = Object.freeze(["description", "secret", "prompt"]);
/** At most this many partie keep their secrets in this browser (the oldest go first); and only this long. */
export const KEEP_BATCHES = 64;
export const KEEP_MS = 60 * 24 * 3_600_000;

const storeKey = () => `${MODULE_ID}.batchSecrets.${globalThis.game?.world?.id ?? "world"}`;

/**
 * Split one item's meta into what the record may keep and what stays GM-side. Returns null for `secret` when there is
 * nothing to keep.
 * @returns {{meta:object, secret:object|null}}
 */
export function splitSecrets(meta) {
  if (!meta || typeof meta !== "object") return { meta: meta ?? {}, secret: null };
  const pub = {};
  const sec = {};
  for (const [k, v] of Object.entries(meta)) {
    if (SECRET_META.includes(k)) { if (v !== undefined && v !== null && v !== "") sec[k] = v; }
    else pub[k] = v;
  }
  return { meta: pub, secret: Object.keys(sec).length ? sec : null };
}

/**
 * A record without its secrets (a copy; the input is not changed) and the secrets per item id.
 * @returns {{rec:object, secrets:Object<string, object>, changed:boolean}}
 */
export function stripRecord(rec) {
  if (!rec || typeof rec !== "object" || !Array.isArray(rec.items)) return { rec, secrets: {}, changed: false };
  const secrets = {};
  let changed = false;
  const items = rec.items.map((it) => {
    if (!it || typeof it !== "object") return it;
    const out = { ...it };
    if ("prompt" in out) { if (out.prompt) (secrets[it.id] ??= {}).prompt = out.prompt; delete out.prompt; changed = true; }
    const { meta, secret } = splitSecrets(it.meta);
    if (secret) { secrets[it.id] = { ...(secrets[it.id] ?? {}), ...secret }; changed = true; }
    if (it.meta && typeof it.meta === "object") out.meta = meta;
    return out;
  });
  return { rec: changed ? { ...rec, items } : rec, secrets, changed };
}

// ---------------------------------------------------------------------------------------------- the browser store

function readStore() {
  try { const v = JSON.parse(globalThis.localStorage?.getItem(storeKey()) ?? "{}"); return v && typeof v === "object" ? v : {}; }
  catch { return {}; }
}

function writeStore(s) {
  try { globalThis.localStorage?.setItem(storeKey(), JSON.stringify(s)); return true; }
  catch (e) { console.warn(`${MODULE_ID} | batch secrets: this browser's storage refused the write`, e); return false; }
}

/** Drop old partie (by time, then the oldest beyond KEEP_BATCHES). Pure. */
export function pruneStore(s, now = Date.now()) {
  const entries = Object.entries(s ?? {}).filter(([, v]) => v && typeof v === "object" && now - (Number(v.at) || 0) <= KEEP_MS);
  entries.sort((a, b) => (Number(b[1].at) || 0) - (Number(a[1].at) || 0));
  return Object.fromEntries(entries.slice(0, KEEP_BATCHES));
}

/** Keep the secrets of a partia's items (merged into what this browser already has for it). */
export function saveSecrets(batchId, secrets, now = Date.now()) {
  if (!batchId || !secrets || !Object.keys(secrets).length) return false;
  const s = readStore();
  const cur = s[batchId]?.items ?? {};
  s[batchId] = { at: now, items: { ...cur, ...secrets } };
  return writeStore(pruneStore(s, now));
}

/** The secrets of one item of a partia ({description?, secret?, prompt?}) or null (another browser sent it). */
export function itemSecret(batchId, itemId) {
  const it = readStore()[batchId]?.items?.[itemId];
  return it && typeof it === "object" ? it : null;
}

/** The item's description: from this browser's store, else (an old record) still in the meta. */
export const itemDescription = (batchId, item) => String(itemSecret(batchId, item?.id)?.description ?? item?.meta?.description ?? "");

/**
 * Bugfix H-06 migration (GM, at start): records written before this fix lose their descriptions / prompts in the world
 * setting; this browser keeps them (nothing is lost for the GM who sent them, or for whichever GM migrates first).
 * @param {{list:()=>object[], write:(rec)=>Promise}} io  record access (batch/record.mjs)
 * @returns {Promise<number>} records stripped
 */
export async function migrateRecordSecrets(io) {
  let n = 0;
  for (const rec of io.list()) {
    const { rec: clean, secrets, changed } = stripRecord(rec);
    if (!changed) continue;
    saveSecrets(rec.id, secrets, Number(rec.createdAt) || Date.now());
    try { await io.write(clean); n++; } catch (e) { console.warn(`${MODULE_ID} | batch secrets: stripping ${rec.id} failed`, e); }
  }
  return n;
}
