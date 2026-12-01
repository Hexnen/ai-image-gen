// Rekordy batchy. Każdy rekord w OSOBNYM ustawieniu świata `batch.<n>` (SLOTS miejsc), bo ustawienie
// jest zapisywane w całości: jedna mapa `batches` pozwalała, by zapis jednego klienta kasował rekord
// dodany w tym samym czasie przez drugiego GM-a. Zdarzenie dla UI: ustawienia mają onChange, który
// woła Hooks.callAll("aiImageGen.batchUpdate", rec) na KAŻDYM kliencie (settings.mjs).
import { MODULE_ID } from "../constants.mjs";
import { redact } from "../redact.mjs";
import { stripRecord, saveSecrets, migrateRecordSecrets } from "./secrets.mjs";
import { holdsRetry } from "./outcome.mjs";
import { sleep } from "../ui-kit/util.mjs";
import { serial as makeSerial, timedWrite } from "../sync/doc-write.mjs";
import { leaseFactory, serverNow } from "../sync/lib.mjs";

export const SLOTS = 32;
export const slotKey = (i) => `batch.${i}`;

export const ACTIVE = ["pending", "cancelling"];
export const TERMINAL = ["done", "error", "cancelled"];
export const isActive = (r) => ACTIVE.includes(r?.status);

/** Czas ważności dzierżawy (lease) ingestu; odnawiana przy każdym markerze postępu. */
export const LEASE_MS = 3 * 60 * 1000;
/** Strojenie (testy ustawiają verifyMs = 0): how long a claim waits for a parallel claim's write before it reads the winner. */
export const tuning = { verifyMs: 1200, refreshMs: 5000 };

const serial = makeSerial();   // C6: the module's one local write queue (sync/doc-write.mjs)

/*
 * Stage 5 (2026-12-01, sync-primitives.md §14): the three claims kept IN a batch record (`lease` = the ingest, `pickClaim` = a pick
 * being applied, `retrying` = "Ponów zapis") are moinen-sync S7 leases {page, user, until, gen}: a claim belongs to a PAGE (one load
 * of one tab), never to a user, and it is live only while
 *   - `until` is ahead of the SERVER clock (the library's serverNow, never this computer's Date.now(): bughunt R4-32),
 *   - its user is active (F12), and
 *   - for a page of THIS user: that page is this page or a live sibling (S1). A crashed tab's lease is free within the S1 ping
 *     (2-15 s) instead of the 3 min it held before; a frozen tab's lease is free once its sibling declared it gone (its siblings
 *     ping it), and the thawed tab learns it lost the lease at its next fence (ingest.mjs).
 * A lease of another user's page cannot be pinged: it lives until `until` or until that user leaves. A record written by an older
 * version ({owner, until}) holds no live lease for this version: all pages must run the same version (reload after an update).
 */
const makeLease = leaseFactory();
/** This page's lease identity (diagnostics; the record's lease.page). */
export const leasePageId = () => makeLease.pageId;

const isDeletion = (v) => {
  if (v === null) return true;
  const FD = globalThis.foundry?.data?.operators?.ForcedDeletion;
  return !!v && typeof v === "object" && ((typeof FD === "function" && v instanceof FD) || v.constructor?.name === "ForcedDeletion");
};
/** Apply dotted-path changes (the library's patch: values, deletions) to a plain record. */
function applyChanges(rec, changes) {
  for (const [path, v] of Object.entries(changes ?? {})) {
    const keys = path.split(".");
    const last = keys.pop();
    let o = rec;
    for (const k of keys) {
      if (o[k] == null || typeof o[k] !== "object") { if (isDeletion(v)) { o = null; break; } o[k] = {}; }
      o = o[k];
    }
    if (!o) continue;
    if (isDeletion(v)) delete o[last];
    else o[last] = structuredClone(v);
  }
}
/*
 * aigen B2 (2026-12-01, harness aigen-2026-12-01T13-31-07, traced in zz-aigen-b2-2026-12-01T14-21-35; test-batch-thaw-stale.mjs):
 * a batch record is ONE world setting, so every write here is a read-modify-write of the WHOLE record from this page's copy. A tab
 * that was frozen and whose socket was cut meanwhile comes back with a copy that lacks every broadcast it missed (moinen-sync D19:
 * Foundry never re-sends them). Its copy still said "pending, my lease, ingested i1" after a sibling had taken the batch over and
 * finished it; the thawed tab then released "its" lease (and, when its fence passed on that copy, wrote markers): the stale whole
 * record went back to the server, the finished batch was "pending" again and its items were applied and booked a second time.
 * Rule: before any read-modify-write of a slot (and in the ingest fence) this page re-reads that slot from the server (the library's
 * D90 io.settings.refresh: one "get" round trip on the same socket, so every broadcast sent before it has been handled too, and
 * what the copy lacks is replayed through Foundry's own handler), and writes NOTHING while its socket is down (socket.io would
 * buffer the write and send it after the reconnect, computed from the old copy). Between the re-read and the write nothing waits
 * on a timer (D20). Without the library io (node tests) the copy is the store itself: nothing to do.
 */
export const REFRESH_MS = 5000;
const syncIO = () => { try { return globalThis.MoinenSync?.io ?? null; } catch { return null; } };
const offline = (io) => !!io && typeof io.online === "function" && !io.online();
/**
 * This page's copy of slot `i` is current (re-read from the server just now) and its socket is up. A socket that is down is
 * waited for (a short blip, a tab just thawed: socket.io reconnects within about a second), at most refreshMs. -> Promise<boolean>
 */
async function freshSlot(i) {
  const io = syncIO();
  if (!io) return true;
  const until = Date.now() + (tuning.refreshMs ?? REFRESH_MS);
  while (offline(io) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  if (offline(io)) return false;
  const refresh = io.settings?.refresh;
  if (typeof refresh !== "function") return true;   // a library copy older than 0.2.5: as before
  let t;
  const guard = new Promise((r) => { t = setTimeout(() => r(false), Math.max(500, until - Date.now())); });
  try {
    const ok = await Promise.race([Promise.resolve().then(() => refresh(`${MODULE_ID}.${slotKey(i)}`)).then((v) => v === true, () => false), guard]);
    return ok && !offline(io);
  } finally { clearTimeout(t); }
}
/** The slot of batch `id` with this page's copy of it made current; -1 when the record is not there (on the server). */
async function freshSlotOf(id) {
  const i = findSlot(id);
  if (i < 0) return -1;
  if (!(await freshSlot(i))) throw Object.assign(new Error(`Batch ${id}: not written: this page's copy may be out of date (connection lost?). Try again.`), { code: "stale" });
  return readSlot(i)?.id === id ? i : findSlot(id);
}
const sameClaim = (a, b) => (a?.page ?? null) === (b?.page ?? null) && (Number(a?.gen) || 0) === (Number(b?.gen) || 0);

/**
 * The batch record as the document the library's lease reads and writes (writes go through this page's serial queue).
 * refresh(): the library's lease (0.2.7 D111) re-reads the slot from the server before every claim / renew / release / check,
 * so its decision is taken on a current copy. update() still re-reads the slot (the whole record is written, and earlier writes
 * of this queue may have waited) and keeps the claim the lease saw as the base: a change of a claim whose holder or gen differs
 * from that base after the re-read is refused (aigen B2).
 */
const slotDoc = (id) => ({
  id: `batch:${id}`,
  read: () => getBatch(id) ?? {},
  refresh: async () => { const i = findSlot(id); return i < 0 ? true : freshSlot(i); },
  update: (changes) => {
    const seen = getBatch(id) ?? {};
    const roots = [...new Set(Object.keys(changes ?? {}).map((p) => p.split(".")[0]))];
    const base = Object.fromEntries(roots.map((k) => [k, seen[k] ?? null]));
    return serial(async () => {
      const i = await freshSlotOf(id);
      if (i < 0) throw new Error(`Batch ${id} not found.`);
      const cur = readSlot(i);
      for (const k of roots) {
        if (k in TTL && !sameClaim(cur[k], base[k])) throw Object.assign(new Error(`Batch ${id}: ${k} changed meanwhile; not written.`), { code: "changed" });
      }
      applyChanges(cur, changes);
      sanitize(cur);
      await writeSlot(i, cur);
      return cur;
    });
  }
});
/** "Ponów zapis" lock (retry.mjs RETRY_LOCK_MS). */
export const RETRY_LEASE_MS = 3 * 60 * 1000;
const TTL = { lease: () => LEASE_MS, pickClaim: () => LEASE_MS, retrying: () => RETRY_LEASE_MS };
const leases = new Map();   // "<batch id>|<path>" -> library lease (it remembers the gen it wrote)
/** The library lease of one claim of one batch record (path: "lease" | "pickClaim" | "retrying"). */
export function batchLease(id, path = "lease") {
  const k = `${id}|${path}`;
  let l = leases.get(k);
  if (!l) {
    l = makeLease(slotDoc(id), path, { ttl: (TTL[path] ?? TTL.lease)(), settleMs: tuning.verifyMs });
    leases.set(k, l);
    if (leases.size > 300) leases.delete(leases.keys().next().value);
  }
  return l;
}
/** A claim stored in a record is live now (any page's), by the library's rule. */
export const claimLive = (id, path) => { try { return batchLease(id, path).current().live; } catch { return false; } };

function readSlot(i) {
  const v = game.settings.get(MODULE_ID, slotKey(i));
  return v && typeof v === "object" && v.id ? structuredClone(v) : null;
}
/**
 * Bugfix H-06: every write goes through here: a description / prompt / module secret never reaches the world setting
 * (players get every world setting); it stays in this browser (batch/secrets.mjs).
 */
function writeSlot(i, rec) {
  // P20 D113: no answer (F18) rejects "writeTimeout" after 15 s instead of holding the module's write queue for good
  if (!rec) return timedWrite(game.settings.set(MODULE_ID, slotKey(i), {}));
  const { rec: clean, secrets } = stripRecord(rec);
  saveSecrets(rec.id, secrets, Number(rec.createdAt) || Date.now());
  return timedWrite(game.settings.set(MODULE_ID, slotKey(i), clean));
}

function findSlot(id) {
  for (let i = 0; i < SLOTS; i++) if (readSlot(i)?.id === id) return i;
  return -1;
}

/** Teksty błędów w rekordach są widoczne dla wszystkich klientów (ustawienie świata) — maskuj sekrety. */
export function sanitize(rec) {
  if (!rec || typeof rec !== "object") return rec;
  if (typeof rec.error === "string") rec.error = redact(rec.error);
  const fix = (arr) => Array.isArray(arr) ? arr.map((f) => (f && typeof f.error === "string" ? { ...f, error: redact(f.error) } : f)) : arr;
  if (rec.failed) rec.failed = fix(rec.failed);
  if (rec.ingest?.failed) rec.ingest.failed = fix(rec.ingest.failed);
  return rec;
}

const hash = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

export const getBatch = (id) => {
  const i = findSlot(id);
  return i < 0 ? null : readSlot(i);
};

export function listBatches() {
  const out = [];
  for (let i = 0; i < SLOTS; i++) { const r = readSlot(i); if (r) out.push(r); }
  return out.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** Najstarszy rekord, który wolno wyrzucić, gdy brakuje miejsca (nigdy aktywny ani czekający na wybór).
 *  Bughunt r4: nor one whose paid results still wait for "Ponów zapis" (or a retry is running on it). */
function evictable() {
  let best = null;
  for (let i = 0; i < SLOTS; i++) {
    const r = readSlot(i);
    if (r && TERMINAL.includes(r.status) && !holdsRetry(r)) {
      const t = r.completedAt ?? r.createdAt ?? 0;
      if (!best || t < best.t) best = { i, t };
    }
  }
  return best?.i ?? -1;
}

function freeSlotFor(id) {
  const start = hash(id) % SLOTS;
  for (let k = 0; k < SLOTS; k++) {
    const i = (start + k) % SLOTS;
    if (!readSlot(i)) return i;
  }
  return evictable();
}

/**
 * All SLOTS are taken by partie still running or waiting for a pick (phase 4.2, adversary TH #1): a localized message
 * that says what to do; `code` "slots" lets callers (the Gotowość plan) wait for a free slot instead of failing.
 */
export function slotsError() {
  const busy = (() => { try { return listBatches().filter((r) => !TERMINAL.includes(r.status) || holdsRetry(r)).length; } catch { return SLOTS; } })();
  const i18n = globalThis.game?.i18n;
  const msg = i18n?.has?.("AIIMG.BatchSlots.Full") ? i18n.format("AIIMG.BatchSlots.Full", { slots: SLOTS, busy })
    : `All ${SLOTS} batch slots are in use (${busy} partie running or waiting for a pick). Wait until some finish, or pick / remove finished ones in Pracownia, then try again.`;
  return Object.assign(new Error(msg), { code: "slots" });
}

export async function putBatch(rec) {
  // Bughunt r5: a NEW record is placed like a lease claim (write, wait, re-read): two GM clients adding a partia at
  // once pick the same free / evictable slot (both read the same settings), and the later write would erase the other
  // record. The client whose record did not stick places it again (that slot now holds a live record, so it is skipped).
  for (let attempt = 0; attempt < 4; attempt++) {
    const placed = await serial(async () => {
      sanitize(rec);
      let i = findSlot(rec.id);
      const isNew = i < 0;
      if (isNew) i = freeSlotFor(rec.id);
      if (i < 0) throw slotsError();
      await writeSlot(i, rec);
      return { i, isNew };
    });
    if (!placed.isNew || !tuning.verifyMs) return rec;
    await sleep(tuning.verifyMs);
    if (readSlot(placed.i)?.id === rec.id || findSlot(rec.id) >= 0) return rec;
  }
  throw slotsError();
}

export function removeBatch(id) {
  return serial(async () => {
    const i = await freshSlotOf(id);   // aigen B2: a stale copy could name a slot that holds another record by now
    if (i < 0) return false;
    await writeSlot(i, null);
    return true;
  });
}

/**
 * Scala `patch` w rekord (undefined = usuń pole).
 * onlyActive: nie nadpisuj rekordu, który już nie jest aktywny.
 * onlyStatus: zapisz tylko, jeśli rekord ma dokładnie ten status (np. dwa okna wyboru tego samego batcha).
 * lease: zapisz tylko, jeśli ta STRONA nadal trzyma dzierżawę ingestu (S7; inaczej zwraca null).
 * aigen B2: najpierw kopia slotu czytana z serwera (freshSlotOf); bez połączenia: z `lease` null, bez niego błąd "stale".
 */
export function patchBatch(id, patch, { onlyActive = false, onlyStatus = null, lease = false } = {}) {
  return serial(async () => {
    let i;
    try { i = await freshSlotOf(id); }   // aigen B2: the whole record is written from this copy: make it current first
    catch (e) { if (lease) return null; throw e; }   // a lease write: "not ours now" (the ingest stops); else the caller shows it
    if (i < 0) return null;
    const cur = readSlot(i);
    if (onlyActive && !isActive(cur)) return cur;
    if (onlyStatus && cur.status !== onlyStatus) return cur;
    if (lease && !batchLease(id, "lease").held()) return null;
    const before = cur.status;
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) delete cur[k];
      else cur[k] = v;
    }
    sanitize(cur);
    await writeSlot(i, cur);
    if (isSettling(before, cur.status)) announceSettled(cur, before);
    return cur;
  });
}

/** The record left the in-flight states for good (finished, failed, cancelled, or waiting for a pick). */
export const isSettling = (before, after) => !SETTLED.includes(before) && SETTLED.includes(after);
const SETTLED = [...TERMINAL, "awaiting-pick"];

/**
 * LOCAL hook (only on the client that wrote the change, unlike "aiImageGen.batchUpdate" which every client gets from
 * the setting's onChange): the call log settles the batch's rows exactly once (batch/index.mjs).
 */
function announceSettled(rec, before) {
  const copy = structuredClone(rec);
  setTimeout(() => { try { Hooks.callAll("aiImageGen.batchSettled", copy, before); } catch (e) { console.warn(`${MODULE_ID} | batchSettled`, e); } }, 0);
}

/**
 * Dzierżawa ingestu: tylko jedna STRONA naraz przetwarza wyniki danego batcha (dwóch GM-ów, dwie karty, ręczne „Sprawdź teraz").
 * S7 claim: write {page, user, until, gen}, wait verifyMs for a parallel claim, read back. Zwraca świeży rekord, gdy dzierżawa jest
 * nasza, inaczej null.
 */
export async function claimLease(id) {
  if (!isActive(getBatch(id))) return null;
  const l = batchLease(id, "lease");
  if (!(await l.claim())) return null;
  const now = getBatch(id);
  if (now && isActive(now) && l.held()) return now;
  if (now && !isActive(now)) await l.release().catch(() => {});
  return null;
}

export async function releaseLease(id) {
  await batchLease(id, "lease").release();
}

/** This page holds the ingest lease of the batch now (the record as this page sees it; false after it rejoined: lib D110). */
export const holdsLease = (id) => batchLease(id, "lease").held();
/** The ingest fence (ingest.mjs): held, decided on a copy re-read from the server now (lib 0.2.7 D111). -> Promise<boolean> */
export const checkLease = (id) => batchLease(id, "lease").check();

/**
 * Bughunt r3: claim the pick of an "awaiting-pick" record before the slow copy / apply, so two GM clients (or tabs)
 * choosing at the same moment cannot both apply. Same scheme as claimLease (S7). The status stays "awaiting-pick" (everything else
 * reads it); the finishing patch removes `pickClaim`, a failure calls releasePick, a crashed page's claim lapses (S1 / until).
 * @returns {Promise<boolean>}
 */
export async function claimPick(id) {
  if (getBatch(id)?.status !== "awaiting-pick") return false;
  const l = batchLease(id, "pickClaim");
  if (!(await l.claim())) return false;
  const now = getBatch(id);
  return !!now && now.status === "awaiting-pick" && l.held();
}

/** Give a pick claim back (the copy or apply failed): another client may choose again at once. */
export async function releasePick(id) {
  if (getBatch(id)?.status !== "awaiting-pick") return;
  await batchLease(id, "pickClaim").release();
}

/**
 * Marker postępu ingestu (wznowienie po restarcie nie dubluje plików ani kosztu); odnawia dzierżawę (until = server time + LEASE_MS)
 * w tym samym zapisie. Zapisuje tylko, gdy ta strona nadal trzyma dzierżawę: inaczej false (ingest stops).
 */
export function markIngested(id, doneIds, cost, failed = [], candidates = [], extra = {}) {
  const l = batchLease(id, "lease");
  return serial(async () => {
    let i;
    try { i = await freshSlotOf(id); } catch { return false; }   // aigen B2: never a marker from a stale copy or while offline
    if (i < 0) return false;
    const cur = readSlot(i);
    const t = serverNow();   // NaN while the server clock is unknown (D51): held() is false then too
    if (!isActive(cur) || !l.held() || !Number.isFinite(t)) return false;
    cur.ingest = { ids: [...doneIds], cost, failed, candidates, ...extra };
    cur.lease = { ...cur.lease, until: t + LEASE_MS };
    sanitize(cur);
    await writeSlot(i, cur);
    return true;
  });
}

/**
 * Sprzątanie: stare zakończone rekordy znikają z listy, przerwane wysyłki (status "submitting" bez
 * odpowiedzi dostawcy) dostają błąd. Czekających na wybór nie usuwamy (kandydaci leżą na dysku).
 */
/** Bugfix H-06: strip the secrets of records written before the fix (GM, at start; this browser keeps them). */
export function migrateBatchSecrets() {
  return serial(() => migrateRecordSecrets({
    list: () => { const out = []; for (let i = 0; i < SLOTS; i++) { const r = readSlot(i); if (r) out.push(r); } return out; },
    write: async (rec) => { const i = findSlot(rec.id); if (i >= 0) await writeSlot(i, rec); }
  }));
}

/** Bughunt r4: ids this page is submitting right now (batch/index.mjs): never closed as interrupted from here. */
export const localSubmits = new Set();
/** A "submitting" record older than this, that this page is not submitting, was interrupted (reload, lost write). */
export const SUBMIT_STALE_MS = 10 * 60_000;

/**
 * Bughunt r4: close interrupted submissions during the session (the poll loop calls this), not only at page load after
 * an hour: such a record counts against the limits, holds a slot and keeps its cell "running". A submission that was in
 * fact still running on another client is not lost: its own "pending" write (no status guard) brings the record back.
 */
export async function closeStaleSubmits(maxAgeMs = SUBMIT_STALE_MS, now = Date.now()) {
  let n = 0;
  for (const r of listBatches()) {
    if (r.status !== "submitting" || localSubmits.has(r.id) || now - (r.createdAt ?? 0) <= maxAgeMs) continue;
    const saved = await patchBatch(r.id, { status: "error", error: "Submission interrupted before the provider confirmed it.", completedAt: now }, { onlyStatus: "submitting" });
    if (saved?.status === "error") n++;
  }
  return n;
}

export async function pruneBatches({ maxAgeDays = 30, pickMaxAgeDays = 180 } = {}) {
  const now = Date.now();
  const DAY = 86_400_000;
  let removed = 0;
  for (const r of listBatches()) {
    const t = r.completedAt ?? r.createdAt ?? 0;
    if (r.status === "submitting" && now - (r.createdAt ?? 0) > 3_600_000) {
      await patchBatch(r.id, { status: "error", error: "Submission interrupted before the provider confirmed it.", completedAt: now });
    } else if (TERMINAL.includes(r.status) && now - t > maxAgeDays * DAY) {
      if (await removeBatch(r.id)) removed++;
    } else if (r.status === "awaiting-pick" && now - t > pickMaxAgeDays * DAY) {
      if (await removeBatch(r.id)) removed++;
    }
  }
  return removed;
}
