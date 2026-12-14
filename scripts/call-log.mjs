// Pełny log wywołań (Fast, wysyłka batcha, wyniki batcha, zablokowane przez limity) i darmowych biegów w tej przeglądarce
// (głębia, wycinanie, Steppe: logFreeRun, koszt 0, costKind "free").
// Pliki miesięczne Data/ai-image-gen/_log/YYYY-MM.json; cache w pamięci; zapisy serializowane.
// Log NIE zawiera kluczy API ani nagłówków (błędy są oczyszczane w `redact`).
// Decyzja 27: plik NIE zawiera też promptów ani opisów (Foundry serwuje Data każdemu, kto zna adres). Trzyma je tylko
// przeglądarka MG-a, który wywołał (log-secrets.mjs); w pamięci wpisy są pełne, przy zapisie pola idą do localStorage
// (najpierw), a do pliku trafia wersja bez nich (z `localOnly: true`). Stare pliki są tak przepisywane raz, przy starcie.
// Zapis jest bezpieczny dla danych: przed nadpisaniem pliku miesiąca czytamy jego aktualną zawartość
// i scalamy po id (drugi GM mógł dopisać wpisy), a błąd odczytu NIGDY nie kończy się nadpisaniem pustym.
import { MODULE_ID, DATA_ROOT } from "./constants.mjs";
import { redact } from "./redact.mjs";
import { ensureDir, uploadOrThrow } from "./save-image.mjs";
import { settlePlan, isPreflightRefusal } from "./batch/settle.mjs";
import { itemDescription } from "./batch/secrets.mjs";
import { stripEntries, carriesSecret, saveLogSecrets, restoreEntry, forgetLogSecrets, LOCAL_FLAG } from "./log-secrets.mjs";
import { serial as makeSerial } from "./sync/doc-write.mjs";
import { freeRunEntry } from "./call-log-free.mjs";

export { redact };
export { LOCAL_PROVIDER, FREE_COST, FREE_KINDS, isFreeEntry, freeStatusOf, freeRunEntry } from "./call-log-free.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;
const DIR = `${DATA_ROOT}/_log`;

export const LOG_FIELDS = [
  "id", "ts", "durationMs", "kind", "status", "provider", "model", "route", "prompt", "description",
  "size", "quality", "imageSize", "thinkingLevel", "refsCount", "cost", "costKind", "tokens",
  "docUuid", "docName", "typeKey", "batchId", "itemId", "error", "user",
  "bytesBefore", "bytesAfter", "optimizedVia", "caller", "transparent",
  "cacheRead", "cacheWrite",  // AI builder (kind "build"): prompt-cache tokens read / written per request
  "estTokens",                // W6-D: estimate {refs, out} (third-party token tables) shown next to the real `tokens`
  "target", "tokenUuid",      // bugfix H-01: the slot a Teraz run was for (portrait / token / both) and its placed token
  "ingestMs", "saveTries",    // 2026-12-09 batch result: time from the result's arrival to its save (retries), failed save attempts before it
  "savedFormat", "rawBytes",  // 2026-12-09 batch result: the saved file's format; a handler's re-save (scene map): the raw file's size
  "resultPath",               // 2026-12-14: the picture the call made, once saved (Pracownia's thumbnail)
  LOCAL_FLAG                  // decision 27: prompt/description kept only in the calling GM's browser (never in the file)
];

const months = new Map();   // "YYYY-MM" -> entry[]
const dirty = new Set();
const replace = new Set();  // miesiące do nadpisania bez scalania (clearLog)
let loading = null;
let needsReload = false;    // listowanie/odczyt plików się nie udało: spróbuj ponownie przy najbliższym odczycie
let lastLoadTry = 0;
let lastBak = 0;
/** Strojenie (testy ustawiają bakEveryMs = 0): kopia .bak poprzedniej zawartości najwyżej raz na tyle ms. */
export const logTuning = { bakEveryMs: 60_000 };
let retryTimer = null;
const serial = makeSerial();   // C6: one write queue for the log files (sync/doc-write.mjs)

const isGM = () => !!game.user?.isGM;

const monthOf = (ts) => String(ts).slice(0, 7);

// ---------- sanitising ----------

/**
 * Tokeny z obiektu usage/usageMetadata (albo z całej odpowiedzi). `img` = the IMAGE part of the INPUT (references; cost-learning
 * reads in - img as the prompt text), `imgOut` (2026-12-09) = the image part of the OUTPUT: Gemini candidatesTokensDetails /
 * output_tokens_by_modality, OpenAI output_tokens_details.image_tokens; with `image: true` (the response carries a picture) and
 * no breakdown, all of `out` (as geminiBatchCost prices it). Before, an NB3 batch row showed only `img: 0` (no references), which
 * read as "no image tokens".
 */
export function tokensFrom(obj, { image = false } = {}) {
  const u = obj?.usage ?? obj?.usageMetadata ?? obj?.usage_metadata ?? obj;
  if (!u || typeof u !== "object") return null;
  // Gemini Interactions API (Nano Banana 2.1 / 3): total_input_tokens / total_output_tokens
  const inT = u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount ?? u.prompt_token_count ?? u.total_input_tokens;
  const outT = u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount ?? u.candidates_token_count ?? u.total_output_tokens;
  if (!Number.isFinite(Number(inT)) && !Number.isFinite(Number(outT))) return null;
  // OpenAI: część wejścia, która była obrazami (referencje), do porównania z szacunkiem referencji (W6-D); Gemini: suma modalności
  // IMAGE z promptTokensDetails (generateContent) / input_tokens_by_modality (Interactions), 0 gdy wejście to sam tekst
  const det = u.promptTokensDetails ?? u.prompt_tokens_details ?? u.input_tokens_by_modality;
  const img = u.input_tokens_details ? Number(u.input_tokens_details.image_tokens)
    : Array.isArray(det) ? det.filter((d) => String(d?.modality ?? "").toUpperCase() === "IMAGE").reduce((a, d) => a + (Number(d?.tokenCount ?? d?.token_count ?? d?.tokens) || 0), 0)
      : NaN;
  // Gemini thinking: billed (text-output rate) but OUTSIDE candidatesTokenCount / total_output_tokens (real NB3 call 2026-12-08:
  // totalTokenCount 2689 = 47 in + 1120 out + 1522 thoughts), so the log keeps it apart: in + out + thoughts = what was billed
  const thoughts = Number(u.thoughtsTokenCount ?? u.thoughts_token_count ?? u.total_thought_tokens);
  const outDet = u.candidatesTokensDetails ?? u.candidates_tokens_details ?? u.output_tokens_by_modality;
  const imgOut = Array.isArray(outDet) ? outDet.filter((d) => String(d?.modality ?? "").toUpperCase() === "IMAGE").reduce((a, d) => a + (Number(d?.tokenCount ?? d?.token_count ?? d?.tokens) || 0), 0)
    : Number.isFinite(Number(u.output_tokens_details?.image_tokens)) ? Number(u.output_tokens_details.image_tokens)
      : image ? Number(outT) || 0 : NaN;
  return { in: Number(inT) || 0, out: Number(outT) || 0, ...(Number.isFinite(img) ? { img } : {}), ...(Number.isFinite(imgOut) ? { imgOut } : {}), ...(thoughts > 0 ? { thoughts } : {}) };
}

/** Limity długości pól tekstowych (plik miesiąca jest przepisywany w całości przy każdym wpisie). */
const FIELD_MAX = { prompt: 8000, description: 2000, docName: 200, docUuid: 200, typeKey: 200, target: 20, tokenUuid: 300, route: 200, model: 120, caller: 64 };

function clean(entry) {
  const e = {};
  for (const f of LOG_FIELDS) if (entry[f] !== undefined && entry[f] !== null && entry[f] !== "") e[f] = entry[f];
  e.id ??= foundry.utils.randomID();
  e.ts ??= new Date().toISOString();
  e.user ??= game.user?.name ?? "";
  for (const [f, max] of Object.entries(FIELD_MAX)) if (typeof e[f] === "string" && e[f].length > max) e[f] = `${e[f].slice(0, max)}…`;
  if (e.error !== undefined) e.error = redact(e.error);
  if (typeof e.cost === "number") e.cost = Math.round(e.cost * 1e6) / 1e6;
  if (typeof e.durationMs === "number") e.durationMs = Math.round(e.durationMs);
  return e;
}

// ---------- storage ----------

function mergeInto(key, arr) {
  const cur = months.get(key) ?? [];
  const seen = new Set(cur.map((x) => x.id));
  // decision 27: entries read from a file get their prompt / description back from this browser's store (if it has them)
  months.set(key, [...arr.filter((x) => x && !seen.has(x.id)).map(restoreEntry), ...cur]);
}

// bughunt r3: ids this client added or changed since its last successful write of their month (id -> change number).
// On write the FILE is the base: another GM's row updates win over this client's stale copy, and rows the file no longer
// has (another GM cleared the log) are dropped, unless this client touched them itself.
const touched = new Map();
let touchSeq = 0;
const touch = (id) => { if (id) touched.set(id, ++touchSeq); };

/** The month as it should be written: the file's rows, this client's version of the rows it touched, then its new rows. */
function rebaseOnFile(key, arr) {
  const cur = months.get(key) ?? [];
  const mine = new Map(cur.map((x) => [x.id, x]));
  const inFile = new Set();
  const out = [];
  for (const f of arr) {
    if (!f || inFile.has(f.id)) continue;
    inFile.add(f.id);
    const m = mine.get(f.id);
    // an untouched row whose public form equals the file's stays as it is in memory (it may still hold its prompt)
    if (m && (touched.has(f.id) || JSON.stringify(stripEntries([m]).arr[0]) === JSON.stringify(f))) out.push(m);
    else out.push(restoreEntry(f));
  }
  for (const m of cur) if (!inFile.has(m.id) && touched.has(m.id)) out.push(m);
  months.set(key, out);
}

/** Nazwy plików w katalogu logu; null gdy listing się nie udał (pusta lista, gdy katalogu jeszcze nie ma). */
async function listedFiles() {
  try {
    return ((await FP().browse("data", DIR)).files ?? []).map((f) => decodeURIComponent(String(f).split("/").pop()));
  } catch (e) {
    // Katalog jeszcze nie istnieje (pierwsze uruchomienie): na pewno nie ma plików, nie pytamy o nie (brak 404 w konsoli).
    return /does not exist|not accessible|ENOENT/i.test(String(e?.message ?? e)) ? [] : null;
  }
}

/** Klucze miesięcy, dla których plik istnieje według listingu katalogu; null gdy listing się nie udał (katalog może nie istnieć). */
async function listedMonths() {
  const files = await listedFiles();
  if (!files) return null;
  const keys = new Set();
  for (const f of files) {
    const m = /^(\d{4}-\d{2})\.json$/.exec(f);
    if (m) keys.add(m[1]);
  }
  return keys;
}

/** Odczyt pliku miesiąca: "ok" | "missing" (wolno utworzyć) | "corrupt" (zła zawartość) | "error" (nie wiemy).
 *  `listed` (z listedMonths) pozwala nie pytać o plik, którego na pewno nie ma (bez błędu 404 w konsoli). */
async function readMonthFile(key, listed = null) {
  if (listed && !listed.has(key)) return { state: "missing" };
  return readJsonFile(`${key}.json`);
}

async function readJsonFile(name) {
  let res;
  try { res = await fetch(`${foundry.utils.getRoute(`${DIR}/${name}`)}?t=${Date.now()}`, { cache: "no-store" }); }
  catch (e) { return { state: "error", error: e }; }
  if (res.status === 404) return { state: "missing" };
  if (!res.ok) return { state: "error", error: new Error(`HTTP ${res.status}`) };
  let text;
  try { text = await res.text(); } catch (e) { return { state: "error", error: e }; }
  try {
    const arr = JSON.parse(text);
    return Array.isArray(arr) ? { state: "ok", arr } : { state: "corrupt", text };
  } catch {
    return { state: "corrupt", text };
  }
}

async function doLoad() {
  lastLoadTry = Date.now();
  lastRefresh = Date.now();
  needsReload = false;
  const keys = new Set([monthOf(new Date().toISOString())]);
  const listed = await listedMonths();
  if (listed) for (const k of listed) keys.add(k);
  else needsReload = true; // brak katalogu albo błąd listowania: niepewne, spróbujemy ponownie
  for (const key of keys) {
    const r = await readMonthFile(key, listed);
    if (r.state === "ok") {
      // decision 27 migration: a file written before the fix still has prompts -> keep them here, rewrite it (writeMonth)
      if (r.arr.some(carriesSecret)) { saveLogSecrets(stripEntries(r.arr).secrets); dirty.add(key); }
      mergeInto(key, r.arr);
    } else if (r.state !== "missing") {
      needsReload = true;
      console.warn(`${MODULE_ID} | log: cannot read ${key}.json (${r.state}); it will not be overwritten blindly`, r.error ?? "");
    }
  }
}

/** Wczytaj istniejące pliki logu (idempotentne; tylko GM). Decyzja 27: stare pliki z promptami są przy tym przepisywane. */
export function initLog() {
  if (!isGM()) return Promise.resolve();
  return (loading ??= doLoad().then(migrateNow));
}

let sideFilesDue = true; // kopie .bak / .corrupt sprawdzane raz na stronę (i ponownie, gdy się nie udało)

/** Decyzja 27: przepisz miesiące, które jeszcze miały prompty, potem kopie .bak / .corrupt-* (w tej samej kolejce co zapisy). */
async function migrateNow() {
  if (dirty.size) await flushLog();
  if (!sideFilesDue) return;
  return serial(async () => {
    try { sideFilesDue = !(await stripSideFiles()); }
    catch (e) { console.warn(`${MODULE_ID} | log: stripping prompts from .bak/.corrupt copies failed (will retry)`, e); }
  });
}

/** JSON-ish text with every "prompt" / "description" string value blanked (for files that do not parse). */
export const redactSecretText = (text) => String(text).replace(/"(prompt|description)"\s*:\s*"(?:[^"\\]|\\.)*"?/g, '"$1":null');

/**
 * Decyzja 27: kopie zapasowe (`YYYY-MM.bak.json`) i odłożone zepsute pliki (`*.corrupt-*.json`) też nie mogą trzymać
 * promptów. Kopia, która się parsuje: sekrety najpierw do tej przeglądarki, potem plik bez nich. Zepsuta: wartości
 * pól wymazane w tekście (nie da się ich przypisać do wpisów). @returns {Promise<boolean>} wszystko czyste
 */
async function stripSideFiles() {
  const files = await listedFiles();
  if (!files) return false;
  let clean = true;
  for (const name of files) {
    if (!/\.bak\.json$|\.corrupt-\d+\.json$/.test(name)) continue;
    const r = await readJsonFile(name);
    if (r.state === "ok") {
      const { arr, secrets, changed } = stripEntries(r.arr);
      if (!changed) continue;
      if (!saveLogSecrets(secrets)) { clean = false; continue; } // nie zapisane lokalnie -> pliku nie ruszamy
      await uploadText(name, JSON.stringify(arr));
    } else if (r.state === "corrupt") {
      const red = redactSecretText(r.text);
      if (red !== r.text) await uploadText(name, red);
    } else if (r.state === "error") clean = false;
  }
  return clean;
}

async function ensureLoaded() {
  await initLog();
  if (needsReload && isGM() && Date.now() - lastLoadTry > 30_000) {
    loading = doLoad();
    await loading;
  }
}

// ---------- 2026-12-09: rows another GM page wrote ----------
// The cache was read once per page: a batch ingested (result rows, settled submit rows) by ANOTHER GM page reached this page
// only when this page wrote the same month itself (writeMonth rebases on the file). A page that only read kept showing the
// submit rows "pending" and no results, though the file had them (real 6-token NB3 batch, api.callLog.readLog()). Now the
// readers re-read the recent month files first and merge by id (rebaseOnFile: the file is the base, this page's own unwritten
// or changed rows stay), at most every REFRESH_MS, in the write queue (never in the middle of a write).

/** Re-read interval of the month files for readers (ms). Tests set 0. */
export const logRefresh = { everyMs: 2000 };
let lastRefresh = 0;

/** The months a refresh re-reads: this one and the previous (another page writes now; a settle may touch last month's submit rows). */
const recentMonths = (now = new Date()) => {
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return [monthOf(now.toISOString()), monthOf(prev.toISOString())];
};

/** Merge what the recent month files hold now into the cache (GM; throttled unless `force`). Never throws. */
async function refreshFromFiles({ force = false } = {}) {
  if (!isGM() || (!force && Date.now() - lastRefresh < logRefresh.everyMs)) return;
  lastRefresh = Date.now();
  try {
    await serial(async () => {
      const listed = await listedMonths();
      for (const key of recentMonths()) {
        if (replace.has(key)) continue;   // this page's clear is waiting to be written: the file is not the base
        const r = await readMonthFile(key, listed);
        if (r.state !== "ok") continue;   // missing / unreadable: keep what this page has
        if (r.arr.some(carriesSecret)) saveLogSecrets(stripEntries(r.arr).secrets);
        rebaseOnFile(key, r.arr);
      }
    });
  } catch (e) { console.warn(`${MODULE_ID} | log: re-reading the month files failed`, e); }
}

async function uploadText(name, text) {
  await ensureDir(DIR);
  // W6-K: a refused upload used to count as written (the entry was silently lost); now it throws -> retry in 30 s
  await uploadOrThrow(DIR, new File([text], name, { type: "application/json" }));
}

async function writeMonth(key) {
  // Świeża zawartość pliku: wpisy dopisane przez innego GM-a nie mogą zniknąć, a niepewny odczyt blokuje zapis.
  const cur = await readMonthFile(key, await listedMonths());
  if (cur.state === "error") throw new Error(`log: cannot read ${key}.json, refusing to overwrite it (${cur.error?.message ?? "?"})`);
  if (cur.state === "corrupt") await uploadText(`${key}.corrupt-${Date.now()}.json`, redactSecretText(cur.text));
  const clearing = replace.has(key);
  // Decyzja 27: sekrety (pamięć + to, co plik jeszcze miał) NAJPIERW do tej przeglądarki, dopiero potem plik bez nich.
  const fileHadSecrets = cur.state === "ok" && !clearing && cur.arr.some(carriesSecret);
  const snap = new Map(touched);
  if (cur.state === "ok" && !clearing) rebaseOnFile(key, cur.arr);
  const { arr: pub, secrets } = stripEntries(months.get(key) ?? []);
  if (!saveLogSecrets(secrets)) {
    // stare prompty z pliku nie mogą zginąć: bez zapisu lokalnego pliku nie przepisujemy (ponowienie przy następnym zapisie)
    if (fileHadSecrets) throw Object.assign(new Error(`log: this browser could not keep the prompts of ${key}.json, refusing to strip the file`), { retryable: false });
    console.warn(`${MODULE_ID} | log: this browser could not keep the newest prompts; they stay only until the page is reloaded`);
  }
  if (cur.state === "ok" && Date.now() - lastBak >= logTuning.bakEveryMs) {
    await uploadText(`${key}.bak.json`, JSON.stringify(stripEntries(cur.arr).arr)); lastBak = Date.now();
  }
  replace.delete(key);
  try { await uploadText(`${key}.json`, JSON.stringify(pub)); }
  catch (e) {
    // bugfix: a failed clearing upload must stay a clear on retry (otherwise the old file is merged back in)
    if (clearing) replace.add(key);
    throw e;
  }
  // written: these rows are now the file's (a change made while uploading keeps its newer number and stays touched)
  for (const x of pub) if (snap.has(x.id) && touched.get(x.id) === snap.get(x.id)) touched.delete(x.id);
}

/** Zapisz brudne miesiące; kolejka seryjna (bez wyścigów). Błąd zapisu nigdy nie psuje generacji (ponowienie za 30 s). */
export function flushLog() {
  if (!isGM()) return Promise.resolve();
  return serial(async () => {
    while (dirty.size) {
      const key = dirty.values().next().value;
      dirty.delete(key);
      try { await writeMonth(key); }
      catch (e) {
        dirty.add(key);
        // Session lost / no upload permission (UploadError retryable:false): retrying on this page cannot help, and every
        // refused upload makes Foundry show its own error toast, so a 30 s timer would repeat it until reload. The entries
        // stay dirty: the next logCall/updateCall writes them again.
        if (e?.retryable === false) { console.warn(`${MODULE_ID} | log: write failed (not retried automatically)`, e); break; }
        console.warn(`${MODULE_ID} | log: write failed (will retry)`, e);
        retryTimer ??= setTimeout(() => { retryTimer = null; flushLog(); }, 30_000);
        retryTimer?.unref?.(); // tylko Node (testy): nie trzymaj procesu
        break;
      }
    }
  });
}

// ---------- API ----------

/** Dopisz wpis. Tylko GM zapisuje. @returns {Promise<object|null>} zapisany wpis */
export async function logCall(entry) {
  try {
    if (!game.user?.isGM) return null;
    // F32: "Empty prompt." / "No API key …" never reached a provider: not a call, not a log row
    if (isPreflightRefusal(entry)) return null;
    await initLog();
    const e = clean(entry);
    const key = monthOf(e.ts);
    if (!months.has(key)) months.set(key, []);
    months.get(key).push(e);
    touch(e.id);
    dirty.add(key);
    Hooks.callAll("aiImageGen.logUpdate", e);
    await flushLog();
    return e;
  } catch (err) {
    console.warn(`${MODULE_ID} | log: logCall failed`, err);
    return null;
  }
}

// ---------- free local runs (2026-12-06, owner; pure rules in call-log-free.mjs) ----------

/** Log one free local run (GM only, through logCall: same file, redaction and secrets rules). Never throws. */
export function logFreeRun(o) {
  try { return logCall(freeRunEntry(o)); }
  catch (err) { console.warn(`${MODULE_ID} | log: free run not logged`, err); return Promise.resolve(null); }
}

/** Zmień pola istniejącego wpisu (np. zapis pliku się nie udał po udanym wywołaniu API). */
export async function updateCall(id, patch) {
  if (!isGM()) return null;
  try {
    await initLog();
    for (const [key, arr] of months) {
      const e = arr.find((x) => x.id === id);
      if (!e) continue;
      Object.assign(e, clean({ ...e, ...patch }));
      touch(e.id);
      dirty.add(key);
      Hooks.callAll("aiImageGen.logUpdate", e);
      await flushLog();
      return e;
    }
  } catch (err) {
    console.warn(`${MODULE_ID} | log: updateCall failed`, err);
  }
  return null;
}

/** Wszystkie wpisy (najnowsze pierwsze), opcjonalnie z zakresu dat (ISO lub Date). */
export async function readLog({ from, to } = {}) {
  if (!isGM()) return [];
  await ensureLoaded();
  await refreshFromFiles();
  const lo = from ? new Date(from).getTime() : -Infinity;
  const hi = to ? new Date(to).getTime() : Infinity;
  return [...months.values()].flat()
    .filter((e) => { const t = Date.parse(e.ts); return t >= lo && t <= hi; })
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
}

export async function clearLog() {
  if (!isGM()) throw new Error("Only a GM can clear the call log.");
  await initLog();
  // decision 27: clearing the log also forgets its prompts in this browser
  forgetLogSecrets([...months.values()].flat().map((e) => e.id));
  touched.clear();
  for (const key of months.keys()) { months.set(key, []); dirty.add(key); replace.add(key); }
  Hooks.callAll("aiImageGen.logUpdate", null);
  await flushLog();
}

/** Wpis wysyłki batcha dla itemu (żeby wynik odziedziczył prompt, rozmiar itd.). */
export function findSubmitEntry(batchId, itemId) {
  for (const arr of months.values()) {
    const e = arr.find((x) => x.kind === "batch-submit" && x.batchId === batchId && x.itemId === itemId);
    if (e) return e;
  }
  return null;
}

/** Wpis „batch-result" dla jednego itemu (sukces albo błąd; `status` nadpisuje, np. "cancelled"). */
export async function logBatchResult(rec, itemId, { ok, status, error, cost = 0, tokens = null, bytesBefore, bytesAfter, optimizedVia, savedFormat, rawBytes, seenAt, saveTries, resultPath } = {}) {
  // 2026-12-09: the submit rows (and a result row) another GM page wrote are read first
  if (isGM()) { await initLog(); await refreshFromFiles(); }
  // wznowiony ingest / ponowne czytanie pliku błędów nie dubluje wpisów
  for (const arr of months.values()) {
    if (arr.some((x) => x.kind === "batch-result" && x.batchId === rec.id && x.itemId === itemId)) return Promise.resolve(null);
  }
  const item = rec.items?.find((i) => i.id === itemId);
  const sub = findSubmitEntry(rec.id, itemId);
  return logCall({
    kind: "batch-result",
    status: status ?? (ok ? "ok" : "error"),
    provider: rec.provider,
    model: rec.model,
    route: rec.endpoint,
    prompt: sub?.prompt,
    description: sub?.description ?? (item ? itemDescription(rec.id, item) : undefined),
    size: sub?.size, quality: sub?.quality, imageSize: sub?.imageSize, thinkingLevel: sub?.thinkingLevel,
    refsCount: sub?.refsCount,
    cost, costKind: "actual",
    tokens: tokens ?? undefined,
    bytesBefore, bytesAfter, optimizedVia,
    savedFormat: savedFormat || undefined, rawBytes: Number(rawBytes) > 0 ? Number(rawBytes) : undefined,
    // czas oczekiwania na wynik (od wysyłki), nie czas jednego żądania. 2026-12-09: until the result was first READ here
    // (`seenAt`, ingest.mjs), not until it was saved: a save retried after 60 s + 180 s no longer counts as provider time;
    // that wait is `ingestMs` (with `saveTries` failed attempts before it)
    durationMs: rec.createdAt ? (Number(seenAt) > 0 ? Number(seenAt) : Date.now()) - rec.createdAt : undefined,
    ingestMs: Number(seenAt) > 0 ? Math.max(0, Date.now() - Number(seenAt)) : undefined,
    saveTries: Number(saveTries) > 0 ? Number(saveTries) : undefined,
    docUuid: item?.target?.uuid ?? item?.meta?.payload?.actorUuid,
    docName: item?.meta?.name ?? sub?.docName,
    typeKey: item?.meta?.typeKey ?? sub?.typeKey,
    batchId: rec.id, itemId,
    resultPath: ok ? resultPath : undefined,
    error
  });
}

/**
 * N5: the batch record is settled (done / error / cancelled / awaiting-pick): write a result row for every item that has
 * none (failed, expired, cancelled and abandoned batches used to write nothing) and give the still "pending" submit
 * rows the item's outcome, so the queued total goes down. Idempotent (a second call finds nothing to do).
 * @returns {Promise<{added:number, updated:number}>}
 */
export async function settleBatchLog(rec) {
  if (!isGM() || !rec?.id) return { added: 0, updated: 0 };
  try {
    await initLog();
    // 2026-12-09: another GM page may have written this batch's rows (its submit rows, its results): read them first
    await refreshFromFiles({ force: true });
    const all = [...months.values()].flat();
    const plan = settlePlan(rec, all);
    for (const u of plan.updates) {
      for (const [key, arr] of months) {
        const e = arr.find((x) => x.id === u.id);
        if (!e) continue;
        e.status = u.status;
        touch(e.id);
        dirty.add(key);
        break;
      }
    }
    const now = new Date().toISOString();
    for (const r of plan.results) {
      const item = rec.items?.find((i) => i.id === r.itemId);
      const sub = findSubmitEntry(rec.id, r.itemId);
      const e = clean({
        kind: "batch-result", status: r.status, ts: now,
        provider: rec.provider, model: rec.model, route: rec.endpoint,
        prompt: sub?.prompt, description: sub?.description ?? (item ? itemDescription(rec.id, item) : undefined),
        size: sub?.size, quality: sub?.quality, imageSize: sub?.imageSize, thinkingLevel: sub?.thinkingLevel, refsCount: sub?.refsCount,
        cost: 0, costKind: "actual",
        durationMs: rec.createdAt ? Date.now() - rec.createdAt : undefined,
        docUuid: item?.target?.uuid ?? item?.meta?.payload?.actorUuid, docName: item?.meta?.name ?? sub?.docName,
        typeKey: item?.meta?.typeKey ?? sub?.typeKey, caller: item?.meta?.caller ?? sub?.caller,
        batchId: rec.id, itemId: r.itemId, error: r.error || undefined
      });
      const key = monthOf(e.ts);
      if (!months.has(key)) months.set(key, []);
      months.get(key).push(e);
      touch(e.id);
      dirty.add(key);
    }
    if (!plan.updates.length && !plan.results.length) return { added: 0, updated: 0 };
    Hooks.callAll("aiImageGen.logUpdate", null);
    await flushLog();
    return { added: plan.results.length, updated: plan.updates.length };
  } catch (err) {
    console.warn(`${MODULE_ID} | log: settleBatchLog failed`, err);
    return { added: 0, updated: 0 };
  }
}

// ---------- export ----------

export const CSV_COLUMNS = ["ts", "kind", "status", "provider", "model", "route", "durationMs", "cost", "costKind",
  "tokensIn", "tokensOut", "tokensThoughts", "cacheRead", "cacheWrite", "size", "quality", "imageSize", "thinkingLevel", "refsCount", "docName", "docUuid",
  "typeKey", "batchId", "bytesBefore", "bytesAfter", "optimizedVia", "savedFormat", "rawBytes", "transparent", "caller", "user", "description", "prompt", "error"];

const csvCell = (v) => {
  let s = v == null ? "" : String(v);
  if (/^[=+@\t\r]/.test(s) || /^-(?!\d)/.test(s)) s = `'${s}`; // formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCSV(entries) {
  const rows = entries.map((e) => CSV_COLUMNS.map((c) =>
    csvCell(c === "tokensIn" ? e.tokens?.in : c === "tokensOut" ? e.tokens?.out : c === "tokensThoughts" ? e.tokens?.thoughts : e[c])));
  return [CSV_COLUMNS.join(","), ...rows.map((r) => r.join(","))].join("\r\n");
}

export const toJSON = (entries) => JSON.stringify(entries, null, 2);
