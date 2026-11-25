// N5: settling a batch's call-log rows when the batch record is finished. Pure: no Foundry imports, testable in Node.
// - every item without a "batch-result" row gets one (a failed / cancelled / expired batch used to write none);
// - every "batch-submit" row still "pending" takes the item's outcome, so "W batchach (szac.)" goes down.

const SETTLED = new Set(["done", "error", "cancelled", "awaiting-pick"]);

/** Log status of one item of a settled record (result rows already written win). */
export function itemStatus(rec, itemId, resultRow) {
  if (resultRow) return resultRow.status === "ok" ? "ok" : resultRow.status === "cancelled" ? "cancelled" : "error";
  if (rec?.status === "cancelled") return "cancelled";
  if (rec?.status === "done" || rec?.status === "awaiting-pick") {
    return (rec.failed ?? []).some((f) => f?.id === itemId) ? "error" : "ok";
  }
  return "error";
}

/**
 * @param {object} rec      batch record (settled: done / error / cancelled / awaiting-pick)
 * @param {object[]} entries log entries (any; only this batch's are used)
 * @returns {{results:{itemId:string, status:string, error:string}[], updates:{id:string, status:string}[]}}
 *   results: rows to add (kind "batch-result", cost 0 actual); updates: submit rows to re-status.
 */
export function settlePlan(rec, entries = []) {
  if (!rec?.id || !SETTLED.has(rec.status)) return { results: [], updates: [] };
  const mine = entries.filter((e) => e?.batchId === rec.id);
  const resultOf = new Map(mine.filter((e) => e.kind === "batch-result").map((e) => [e.itemId, e]));
  const results = [];
  const status = new Map();
  for (const item of rec.items ?? []) {
    const row = resultOf.get(item.id);
    const st = itemStatus(rec, item.id, row);
    status.set(item.id, st);
    if (row) continue;
    // awaiting-pick / done: ingest wrote a row per item; only a missing one (old record) is filled in, as unknown cost
    const failedEntry = (rec.failed ?? []).find((f) => f?.id === item.id);
    const error = st === "ok" ? "" : String(failedEntry?.error || rec.error || (st === "cancelled" ? "Cancelled." : "No result."));
    results.push({ itemId: item.id, status: st, error });
  }
  const updates = mine
    .filter((e) => e.kind === "batch-submit" && e.status === "pending")
    .map((e) => ({ id: e.id, status: status.get(e.itemId) ?? (rec.status === "cancelled" ? "cancelled" : rec.status === "error" ? "error" : "ok") }));
  return { results, updates };
}

/**
 * Submit rows that still say "pending" although their batch is no longer in flight (the record is finished or gone):
 * the call log shows them as "untracked" and leaves them out of the queued total.
 * @param {object} entry  log entry
 * @param {(batchId:string) => object|null} recordOf
 */
export function isStalePending(entry, recordOf) {
  if (entry?.kind !== "batch-submit" || entry.status !== "pending") return false;
  const rec = entry.batchId ? recordOf(entry.batchId) : null;
  return !rec || !["pending", "cancelling", "submitting"].includes(rec.status);
}

/**
 * F32: a pre-flight refusal ("Empty prompt.", "No API key for …", bad version / reference count) never reached a
 * provider: it is not a call and does not belong in the log.
 */
export function isPreflightRefusal(entry) {
  if (!entry || entry.status !== "error") return false;
  if (Number(entry.durationMs) !== 0 || Number(entry.cost) > 0 || entry.tokens) return false;
  return /^(Empty prompt|No API key\b|Versions must be between|Too many reference images)/i.test(String(entry.error ?? ""));
}
