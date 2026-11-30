// Rekordy batchy. Każdy rekord w OSOBNYM ustawieniu świata `batch.<n>` (SLOTS miejsc), bo ustawienie
// jest zapisywane w całości: jedna mapa `batches` pozwalała, by zapis jednego klienta kasował rekord
// dodany w tym samym czasie przez drugiego GM-a. Zdarzenie dla UI: ustawienia mają onChange, który
// woła Hooks.callAll("aiImageGen.batchUpdate", rec) na KAŻDYM kliencie (settings.mjs).
import { MODULE_ID } from "../constants.mjs";
import { redact } from "../redact.mjs";
import { stripRecord, saveSecrets, migrateRecordSecrets } from "./secrets.mjs";
import { holdsRetry } from "./outcome.mjs";
import { sleep } from "../ui-kit/util.mjs";
import { serial as makeSerial } from "../sync/doc-write.mjs";

export const SLOTS = 32;
export const slotKey = (i) => `batch.${i}`;

export const ACTIVE = ["pending", "cancelling"];
export const TERMINAL = ["done", "error", "cancelled"];
export const isActive = (r) => ACTIVE.includes(r?.status);

/** Czas ważności dzierżawy (lease) ingestu; odnawiana przy każdym markerze postępu. */
export const LEASE_MS = 3 * 60 * 1000;
/** Strojenie (testy ustawiają verifyMs = 0). */
export const tuning = { verifyMs: 1200 };

const serial = makeSerial();   // C6: the module's one local write queue (sync/doc-write.mjs)

// W6-K: dzierżawa należy do KLIENTA (karty przeglądarki), nie do użytkownika: ten sam MG w dwóch kartach
// (albo agent zalogowany jako ten sam użytkownik) nie może ingestować tego samego batcha równolegle.
const CLIENT = Math.random().toString(36).slice(2, 10);
export const leaseOwnerId = () => (game.user?.id ? `${game.user.id}:${CLIENT}` : null);
const me = leaseOwnerId;

function readSlot(i) {
  const v = game.settings.get(MODULE_ID, slotKey(i));
  return v && typeof v === "object" && v.id ? structuredClone(v) : null;
}
/**
 * Bugfix H-06: every write goes through here: a description / prompt / module secret never reaches the world setting
 * (players get every world setting); it stays in this browser (batch/secrets.mjs).
 */
function writeSlot(i, rec) {
  if (!rec) return game.settings.set(MODULE_ID, slotKey(i), {});
  const { rec: clean, secrets } = stripRecord(rec);
  saveSecrets(rec.id, secrets, Number(rec.createdAt) || Date.now());
  return game.settings.set(MODULE_ID, slotKey(i), clean);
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
    const i = findSlot(id);
    if (i < 0) return false;
    await writeSlot(i, null);
    return true;
  });
}

/**
 * Scala `patch` w rekord (undefined = usuń pole).
 * onlyActive: nie nadpisuj rekordu, który już nie jest aktywny.
 * onlyStatus: zapisz tylko, jeśli rekord ma dokładnie ten status (np. dwa okna wyboru tego samego batcha).
 * leaseOwner: zapisz tylko, jeśli ten klient nadal trzyma dzierżawę (inaczej zwraca null).
 */
export function patchBatch(id, patch, { onlyActive = false, onlyStatus = null, leaseOwner = null } = {}) {
  return serial(async () => {
    const i = findSlot(id);
    if (i < 0) return null;
    const cur = readSlot(i);
    if (onlyActive && !isActive(cur)) return cur;
    if (onlyStatus && cur.status !== onlyStatus) return cur;
    if (leaseOwner && cur.lease && cur.lease.owner !== leaseOwner && cur.lease.until > Date.now()) return null;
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
 * Dzierżawa ingestu: tylko jeden klient naraz przetwarza wyniki danego batcha (dwóch GM-ów, ręczne
 * „Sprawdź teraz"). Zwraca świeży rekord, gdy dzierżawa jest nasza, inaczej null.
 */
export async function claimLease(id) {
  const claimed = await serial(async () => {
    const i = findSlot(id);
    if (i < 0) return null;
    const cur = readSlot(i);
    if (!isActive(cur)) return null;
    const now = Date.now();
    if (cur.lease && cur.lease.owner !== me() && cur.lease.until > now) return null;
    cur.lease = { owner: me(), until: now + LEASE_MS };
    await writeSlot(i, cur);
    return cur;
  });
  if (!claimed) return null;
  // Drugi klient mógł zapisać równolegle: poczekaj, aż jego zapis dotrze, i sprawdź, kto wygrał.
  if (tuning.verifyMs) await sleep(tuning.verifyMs);
  const now = getBatch(id);
  return now && isActive(now) && now.lease?.owner === me() ? now : null;
}

export async function releaseLease(id) {
  const cur = getBatch(id);
  if (cur?.lease?.owner === me()) await patchBatch(id, { lease: undefined });
}

/**
 * Bughunt r3: claim the pick of an "awaiting-pick" record before the slow copy / apply, so two GM clients (or tabs)
 * choosing at the same moment cannot both apply. Same scheme as claimLease: write our claim, wait for a parallel write
 * to arrive, re-read and continue only when the claim is still ours. The status stays "awaiting-pick" (everything else
 * reads it); the finishing patch removes `pickClaim`, a failure calls releasePick, a crashed client's claim expires.
 * @returns {Promise<boolean>}
 */
export async function claimPick(id) {
  const claimed = await serial(async () => {
    const i = findSlot(id);
    if (i < 0) return null;
    const cur = readSlot(i);
    if (cur.status !== "awaiting-pick") return null;
    const now = Date.now();
    if (cur.pickClaim && cur.pickClaim.owner !== me() && cur.pickClaim.until > now) return null;
    cur.pickClaim = { owner: me(), until: now + LEASE_MS };
    await writeSlot(i, cur);
    return cur;
  });
  if (!claimed) return false;
  if (tuning.verifyMs) await sleep(tuning.verifyMs);
  const now = getBatch(id);
  return !!now && now.status === "awaiting-pick" && now.pickClaim?.owner === me();
}

/** Give a pick claim back (the copy or apply failed): another client may choose again at once. */
export async function releasePick(id) {
  const cur = getBatch(id);
  if (cur?.pickClaim?.owner === me()) await patchBatch(id, { pickClaim: undefined }, { onlyStatus: "awaiting-pick" });
}

/** Marker postępu ingestu (wznowienie po restarcie nie dubluje plików ani kosztu); odnawia dzierżawę. */
export async function markIngested(id, doneIds, cost, failed = [], candidates = [], extra = {}) {
  const saved = await patchBatch(id, {
    ingest: { ids: [...doneIds], cost, failed, candidates, ...extra },
    lease: { owner: me(), until: Date.now() + LEASE_MS },
  }, { onlyActive: true, leaseOwner: me() });
  return !!saved && isActive(saved) && saved.lease?.owner === me();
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
