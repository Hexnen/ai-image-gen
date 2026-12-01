// Odpytywanie batchy: każdy GM mający klucz API sprawdza status (to tylko GET); ingest wyników
// wymaga dzierżawy w rekordzie (record.mjs), więc dwóch GM-ów nie dubluje plików ani kosztu.
// Dawniej ingestował tylko „aktywny GM" — jeśli on nie miał klucza, nikt nie przetwarzał wyników.
// Stage 5 (2026-12-01, sync-primitives.md §14): per GM USER only its ACTING page polls (moinen-sync role "jobs", sync/lib.mjs):
// a second tab, a tablet, an agent's browser of the same GM do nothing here (before, every tab polled and raced for the lease).
// The page that BECOMES the jobs page (start-up, the acting tab crashed / closed / was frozen) catches up at once: clean-up + a
// check. "Sprawdź teraz" (or a cancel) on another tab of that GM is forwarded to the jobs page over the bus.
import { getKey } from "../settings.mjs";
import { requireUsableKey } from "../key-check.mjs";
import { listBatches, getBatch, patchBatch, isActive, pruneBatches, closeStaleSubmits } from "./record.mjs";
import { checkOpenAI, cancelOpenAI } from "./openai.mjs";
import { checkGemini, cancelGemini } from "./gemini.mjs";
import { LOCAL_ABANDON_MS } from "./outcome.mjs";
import { nextPollDelay, FAST_MS, SLOW_MS } from "./poll-plan.mjs";
import { role } from "../sync/lib.mjs";
import { busOn, busEmit } from "../sync/bus.mjs";

/** Bus message: "check the batches now" from a tab of this GM that is not its jobs page (to the user's own pages). */
export const POLL_NOW = "moinens-ai-gen.poll-now";

/** The slow interval (kept for callers that read it); the poller itself is adaptive (poll-plan.mjs). */
export const CHECK_EVERY_MS = SLOW_MS;
/** Rekord aktywny dłużej niż to jest porzucany (OpenAI wygasza batch po 24 h, pliki Gemini po 48 h). */
export const MAX_AGE_MS = LOCAL_ABANDON_MS;
let timer = null;
let running = false;
/** This client's last finished check and the next timer tick (shown in the batches window; nothing is stored). */
export const pollState = { lastCheckAt: 0, nextCheckAt: 0, adaptive: true, fastMs: FAST_MS, slowMs: SLOW_MS };
let kickedAt = 0;
const warnedNoKey = new Set();

const IMPL = {
  openai: { check: checkOpenAI, cancel: cancelOpenAI },
  gemini: { check: checkGemini, cancel: cancelGemini },
};

// W6-B: a key with a visible non-ASCII character counts as missing here (no fetch that would throw on the header)
const keyOf = (provider) => {
  if (MOCKS.has(provider)) return "mock";   // a test provider (below): never a real key
  try { return requireUsableKey(getKey(provider)); } catch { return ""; }
};

/**
 * TEST SEAM (stage 5 live harness, dev-shared/harness/suites/aigen.mjs): an offline provider whose `check(apiKey, rec)` /
 * `cancel(apiKey, rec)` the harness supplies (it feeds the real ingest engine with made-up rows). Only ids starting with "mock";
 * its key is the string "mock" (no API key is read or sent). Nothing in the module registers one.
 */
const MOCKS = new Set();
export function _testProvider(id, impl) {
  if (!/^mock[\w-]*$/.test(String(id)) || typeof impl?.check !== "function") throw new Error("test providers: id mock*, impl {check, cancel}");
  IMPL[id] = { check: impl.check, cancel: impl.cancel ?? (async () => {}) };
  MOCKS.add(id);
}

function warnNoKey(rec) {
  if (warnedNoKey.has(rec.provider)) return;
  warnedNoKey.add(rec.provider);
  console.warn(`moinens-ai-gen | batch ${rec.id}: no ${rec.provider} API key on this client, results are not collected here`);
  // bugfix H-18: the provider's name ("OpenAI"), not its id ("openai")
  import("../providers/index.mjs").then((m) => m.PROVIDERS?.[rec.provider]?.label ?? rec.provider, () => rec.provider).then((name) => {
    try { ui.notifications?.warn(game.i18n.format("AIIMG.BatchNoKey", { provider: foundry.utils.escapeHTML(String(name)) })); }
    catch { /* UI jeszcze niegotowe */ }
  });
}

/**
 * `force` (przycisk „Sprawdź teraz") pomija tylko czekanie na timer; ingest i tak wymaga dzierżawy. Only on this GM's jobs page
 * (stage 5); on another tab a forced check is sent to the jobs page instead (returns "forwarded").
 */
export async function checkBatches({ force = false } = {}) {
  if (!game.user?.isGM) return;
  if (!role.mineNow("jobs")) {
    if (force) { try { busEmit(POLL_NOW, {}, { to: [game.user.id] }); } catch { /* no socket */ } return "forwarded"; }
    return;
  }
  if (running) return;
  running = true;
  try {
    // bughunt r4: interrupted submissions are closed during the session too (pruneBatches runs only at page load)
    try { await closeStaleSubmits(); } catch (e) { console.warn("moinens-ai-gen | closing interrupted submissions failed", e); }
    for (const listed of listBatches().filter(isActive)) {
      const rec = getBatch(listed.id);          // świeży rekord (inny GM mógł go zmienić w międzyczasie)
      if (!rec || !isActive(rec)) continue;
      const impl = IMPL[rec.provider];
      if (!impl) continue;
      const apiKey = keyOf(rec.provider);
      if (!apiKey) { warnNoKey(rec); continue; }
      try {
        await impl.check(apiKey, rec);
      } catch (e) {
        console.warn(`moinens-ai-gen | batch ${rec.id} check failed (will retry)`, e);
      }
      // aigen B2: a record write can refuse now (this page's copy could not be made current, e.g. offline): next tick
      try { await enforceMaxAge(rec.id); } catch (e) { console.warn(`moinens-ai-gen | batch ${rec.id}: max-age check failed (will retry)`, e); }
    }
  } finally {
    running = false;
    pollState.lastCheckAt = Date.now();
  }
}

async function enforceMaxAge(id) {
  const cur = getBatch(id);
  if (!isActive(cur) || Date.now() - (cur.createdAt ?? Date.now()) <= MAX_AGE_MS) return;
  await patchBatch(id, {
    status: "error", error: `No result after ${MAX_AGE_MS / 3_600_000} h; abandoned locally.`,
    completedAt: Date.now(), lease: undefined,
  }, { onlyActive: true });
}

/**
 * UX phase 3 (I-14): one adaptive poller (30 s while a young batch is out, else 5 min). Other modules (Talking Heads)
 * no longer run their own timer when `pollState.adaptive` is there; they call kickPoller() after a submit instead.
 */
function schedule() {
  if (!started) return;
  clearTimeout(timer);
  let delay = SLOW_MS;
  try { delay = nextPollDelay(listBatches(), Date.now(), { kickedAt }); } catch { /* settings not ready: slow */ }
  pollState.nextCheckAt = Date.now() + delay;
  timer = setTimeout(async () => {
    timer = null;
    try { await checkBatches(); } finally { schedule(); }
  }, delay);
}
let started = false;

export function startPoller() {
  if (started || !game.user?.isGM) return;
  started = true;
  // stage 5: the clean-up and the first check run on the page that holds (or later takes over) this GM's "jobs" role
  role.duty("jobs", async () => {
    await pruneBatches().catch((e) => console.warn("moinens-ai-gen | prune failed", e));
    await checkBatches();
    if (started) schedule();
  });
  busOn(POLL_NOW, (_msg, senderId) => { if (senderId === game.user?.id && role.mineNow("jobs")) checkBatches({ force: true }); });
  schedule();
  // a batch was just sent (here or by another GM): switch to the fast pace now instead of after the slow wait
  Hooks.on("aiImageGen.batchUpdate", (rec) => {
    if (!rec || !["pending", "submitting", "cancelling"].includes(rec.status)) return;
    if (pollState.nextCheckAt - Date.now() <= FAST_MS) return;
    let fast = false;
    try { fast = nextPollDelay(listBatches(), Date.now(), { kickedAt }) === FAST_MS; } catch { /* not ready */ }
    if (fast) schedule();   // only ever brings the next check forward, never pushes it back
  });
}

/** Ask at the fast pace for the next FAST_WINDOW (e.g. right after a submit); the timer is rescheduled at once. */
export function kickPoller() {
  kickedAt = Date.now();
  if (started && pollState.nextCheckAt - Date.now() > FAST_MS) schedule();
}

export function stopPoller() {
  clearTimeout(timer);
  timer = null;
  started = false;
}

/** Anuluj u dostawcy. Rekord przechodzi w "cancelling"; końcowy stan ustawia kolejny check. */
export async function cancelBatch(id) {
  const rec = getBatch(id);
  if (!rec || !isActive(rec)) return rec;
  const impl = IMPL[rec.provider];
  const apiKey = keyOf(rec.provider);
  if (!impl || !apiKey) throw new Error(`Brak klucza API dla ${rec.provider}`);
  await impl.cancel(apiKey, rec);
  const saved = await patchBatch(id, { status: "cancelling" }, { onlyActive: true });
  checkBatches({ force: true });
  return saved;
}

/**
 * Porzuć rekord, który utknął (np. wyniki wygasły, klucz zmieniony): próbuje anulować u dostawcy
 * (best effort) i zamyka rekord lokalnie. Nie usuwa go z listy.
 */
export async function abandonBatch(id, reason = "Abandoned locally.") {
  const rec = getBatch(id);
  if (!rec || !(isActive(rec) || rec.status === "submitting")) return rec;
  const impl = IMPL[rec.provider];
  const apiKey = keyOf(rec.provider);
  if (impl && apiKey && rec.remoteId) { try { await impl.cancel(apiKey, rec); } catch { /* best effort */ } }
  return patchBatch(id, { status: "cancelled", error: reason, completedAt: Date.now(), ingest: undefined, lease: undefined });
}
