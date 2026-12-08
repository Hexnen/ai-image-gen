// Silnik batch (bez UI). Zdarzenie: Hooks.callAll("aiImageGen.batchUpdate", record).
import { getKey } from "../settings.mjs";
import { requireUsableKey } from "../key-check.mjs";
import { reserveBudget } from "../limits.mjs";
import { PROVIDERS, supportsBatchFor } from "../providers/index.mjs";
import { estimateBatchCost } from "./cost.mjs";
import { estimateBatchInfo } from "../cost-learning.mjs";
import { newBatchId, keyTag } from "./util.mjs";
import { normalizeError } from "../providers/util.mjs";
import { putBatch, patchBatch, removeBatch, getBatch, localSubmits } from "./record.mjs";
import { submitOpenAI, cancelOpenAI } from "./openai.mjs";
import { submitGemini, cancelGemini } from "./gemini.mjs";
import { logCall, settleBatchLog, readLog } from "../call-log.mjs";
import { getBatch as getOne } from "./record.mjs";
import { role } from "../sync/lib.mjs";

export { listBatches, getBatch, removeBatch, isActive, pruneBatches, migrateBatchSecrets } from "./record.mjs";
export { checkBatches, startPoller, stopPoller, kickPoller, cancelBatch, abandonBatch, CHECK_EVERY_MS, pollState, _testProvider } from "./poller.mjs";
export { outcomeOf, attentionList, timingOf, describeItem, groupItems, subjectOf } from "./outcome.mjs";
export { estimateBatchCost } from "./cost.mjs";
export { retryBatchSave, retryableItems, isRetryableFailure } from "./retry.mjs";

let settling = false;
/**
 * N5: settle the call-log rows of every batch when its record is finished (local hook from record.mjs: only the client
 * that wrote the change), plus once at start-up for submit rows still "pending" whose record already finished. Stage 5: that
 * start-up sweep runs on this GM's jobs page only (and again on a page that takes the role over), not in every tab.
 */
export async function startSettler() {
  if (settling || !game.user?.isGM) return;
  settling = true;
  Hooks.on("aiImageGen.batchSettled", (rec) => { settleBatchLog(rec).catch(() => {}); });
  role.duty("jobs", sweepSettled);
}

async function sweepSettled() {
  try {
    const ids = new Set((await readLog()).filter((e) => e.kind === "batch-submit" && e.status === "pending" && e.batchId).map((e) => e.batchId));
    for (const id of ids) {
      const rec = getOne(id);
      if (rec && ["done", "error", "cancelled", "awaiting-pick"].includes(rec.status)) await settleBatchLog(rec);
    }
  } catch (e) { console.warn("moinens-ai-gen | settling batch log rows", e); }
}

const SUBMIT = { openai: submitOpenAI, gemini: submitGemini };
const CANCEL = { openai: cancelOpenAI, gemini: cancelGemini };

/**
 * @param {object} p
 * @param {"openai"|"gemini"} p.provider
 * @param {string} p.model
 * @param {{id:string, prompt:string, refs?:Blob[], width?:number, height?:number, quality?:string,
 *          target:{uuid:string, field?:string}, meta?:{system?:string, docType?:string, name?:string}}[]} p.items
 * @returns {Promise<object>} zapisany rekord batcha
 */
export async function submitBatch({ provider, model, items, pick = false }) {
  if (!PROVIDERS[provider]?.supportsBatch || !SUBMIT[provider]) {
    throw new Error(`Provider "${provider}" nie obsługuje batcha (OpenRouter: brak Batch API).`);
  }
  // W6-F: gpt-image-2.6 (Flare/Sunburst) has no Batch API (OpenAI model pages): refuse before any upload
  if (!supportsBatchFor(provider, model)) throw new Error(`Model "${model}" nie obsługuje batcha (OpenAI: brak Batch API dla gpt-image-2.6); użyj trybu Teraz.`);
  if (!items?.length) throw new Error("Batch: brak itemów.");
  if (new Set(items.map((i) => i.id)).size !== items.length) throw new Error("Batch: id itemów muszą być unikalne.");
  // Id pozycji są kluczami w rekordzie (ustawienie świata rozwija kropki w kluczach) i custom_id u dostawcy.
  if (items.some((i) => !/^[A-Za-z0-9_-]{1,64}$/.test(String(i.id)))) throw new Error("Batch: id itemów mogą zawierać tylko litery, cyfry, _ i -.");
  const apiKey = requireUsableKey(getKey(provider)); // W6-B: non-ASCII key -> ApiKeyError before any upload
  if (!apiKey) throw new Error(`Brak klucza API dla ${PROVIDERS[provider].label}.`);

  // the same price path as the windows (estimateBatchInfo: learned when the log has real runs, else the table; each item's prompt
  // text priced): `estimatedCost` = the limit (with margin) the budget reserves and the record keeps (pendingBatchCost, wallet);
  // `estimatedDisplay` = the expected price the windows showed, for the submit log rows and the batch lists
  const { limit: estimatedCost, display: estimatedDisplay } = estimateBatchInfo(provider, model, items);
  const logItems = (extra, perItemCost) => Promise.all(items.map((i) => logCall({
    provider, model, prompt: i.prompt, description: i.meta?.description,
    size: i.width && i.height ? `${i.width}x${i.height}` : undefined,
    quality: provider === "openai" ? i.quality : undefined,
    imageSize: provider === "gemini" ? i.imageSize : undefined,
    thinkingLevel: provider === "gemini" ? i.thinkingLevel : undefined,
    refsCount: i.refs?.length ?? 0,
    docUuid: i.target?.uuid ?? i.meta?.payload?.actorUuid, docName: i.meta?.name, typeKey: i.meta?.typeKey, itemId: i.id,
    cost: perItemCost, costKind: "estimated", ...extra
  })));
  // Rezerwacja budżetu na czas wysyłki: równoległe wysyłki widzą się nawzajem. Zwalniana po zapisie rekordu
  // (od tej chwili koszt liczy pendingBatchCost()), także przy błędzie.
  let release;
  try {
    release = reserveBudget(estimatedCost, { count: items.length, batch: true });
  } catch (e) {
    await logItems({ kind: "limit-blocked", status: "blocked", error: e.message, durationMs: 0 }, estimatedCost / items.length);
    throw e;
  }
  try {
    return await send();
  } finally {
    release();
  }

  async function send() {
    // Rekord „submitting" powstaje PRZED wywołaniem dostawcy: jeśli zapis po udanej wysyłce się nie uda
    // (rozłączenie, uprawnienia), batch nie zostaje płatnym sierotą bez śladu.
    const id = newBatchId();
    const tag = await keyTag(apiKey);   // bughunt r4: which key sent it (a hash tag, never the key)
    const rec = {
      id,
      provider, model,
      status: "submitting",
      createdAt: Date.now(),
      estimatedCost,
      estimatedDisplay,
      // Blobów nie trzymamy w ustawieniach — tylko to, czego potrzebuje ingest.
      items: items.map(({ id: itemId, target, meta }) => ({ id: itemId, target: { field: "img", ...target }, meta: meta ?? {} })),
      ...(pick ? { pick: true } : {}),
      ...(tag ? { keyTag: tag } : {}),
    };
    localSubmits.add(id);   // bughunt r4: the poll loop does not close this one as interrupted while it is sent from here
    try {
      return await sendRecorded(id, rec);
    } finally {
      localSubmits.delete(id);
    }
  }

  async function sendRecorded(id, rec) {
    await putBatch(rec);
    release(); // od teraz koszt liczy pendingBatchCost() ("submitting"): bez podwójnego liczenia w limitach

    const t0 = performance.now();
    let submitted;
    try {
      submitted = await SUBMIT[provider]({ apiKey, model, items });
    } catch (e) {
      await removeBatch(id).catch(() => {});
      const err = normalizeError(e);
      await logItems({ kind: "batch-submit", status: "error", error: err.message, durationMs: performance.now() - t0 }, 0);
      throw err;
    }
    const { remoteId, endpoint, files } = submitted;

    let saved;
    try {
      // Bughunt r5: the GM may have abandoned the record ("cancelled") while it was being sent: it must not come back to
      // life. Only a record still "submitting", or one closed as interrupted ("error", closeStaleSubmits), turns pending.
      let st = getBatch(id)?.status;
      for (let k = 0; k < 3 && st !== "cancelled"; k++) {
        saved = await patchBatch(id, { remoteId, endpoint, status: "pending", error: undefined, completedAt: undefined, ...(files?.length ? { files } : {}) },
          st ? { onlyStatus: st } : {});
        if (!saved || saved.status === "pending") break;
        st = saved.status;   // changed between the read and the write (serial queue): decide again on the new status
      }
      if (st === "cancelled") {
        let cancelled = true;
        try { await CANCEL[provider](apiKey, { remoteId }); } catch { cancelled = false; }
        await patchBatch(id, { remoteId, endpoint, ...(files?.length ? { files } : {}) }, { onlyStatus: "cancelled" }).catch(() => {});
        await logItems({ kind: "batch-submit", status: "error", route: endpoint, batchId: id, durationMs: performance.now() - t0,
          error: `Batch ${remoteId} was abandoned while it was being sent; cancel ${cancelled ? "requested" : "FAILED"}.` }, 0);
        throw Object.assign(new Error(`Batch ${remoteId} was abandoned while it was being sent. ${cancelled ? "Cancellation was requested." : "Cancel it manually at the provider."}`), { abandoned: true });
      }
      if (!saved) throw new Error("the batch record disappeared");
      if (saved.status !== "pending") throw new Error(`the batch record changed to "${saved.status}"`);
    } catch (e) {
      if (e?.abandoned) throw e;
      // Dostawca przyjął zlecenie, a my nie umiemy go zapisać: nie zostawiaj płatnego batcha bez nadzoru.
      let cancelled = true;
      try { await CANCEL[provider](apiKey, { remoteId }); } catch { cancelled = false; }
      await logItems({ kind: "batch-submit", status: "error", route: endpoint, batchId: id, durationMs: performance.now() - t0,
        error: `Batch ${remoteId} was created at the provider but could not be saved (${e.message}); cancel ${cancelled ? "requested" : "FAILED"}.` }, 0);
      await removeBatch(id).catch(() => {});
      throw new Error(`Batch ${remoteId} was created but could not be saved (${e.message}). ${cancelled ? "Cancellation was requested." : "Cancel it manually at the provider."}`);
    }
    await logItems({ kind: "batch-submit", status: "pending", route: endpoint, batchId: id, durationMs: performance.now() - t0 },
      estimatedDisplay / items.length);
    return saved;
  }
}
