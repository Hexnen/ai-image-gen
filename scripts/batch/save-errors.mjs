// 2026-12-09 the failed save attempts of a batch's items (ingest.mjs `saveErrors`: item id -> {n, error, at, saved?}), for the
// batches window and the notification. Before, a result whose save failed and later worked left no trace anywhere the GM looks
// (only a console.warn on the page that ingested it). Pure: no Foundry globals (dev/test-batch-retry.mjs).

/**
 * The items of `rec` with failed save attempts, oldest first: {id, n, error, at, state} where state is "saved" (a later attempt
 * worked), "retrying" (the batch is still being ingested) or "failed" (gave up: its entry in `failed` says why).
 */
export function saveErrorList(rec) {
  const all = { ...(rec?.ingest?.saveErrors ?? {}), ...(rec?.saveErrors ?? {}) };
  const active = ["pending", "cancelling"].includes(rec?.status);
  return Object.entries(all)
    .filter(([, e]) => Number(e?.n) > 0)
    .map(([id, e]) => ({ id, n: Number(e.n), error: String(e.error ?? ""), at: Number(e.at) || 0, state: e.saved ? "saved" : active ? "retrying" : "failed" }))
    .sort((a, b) => a.at - b.at);
}

/** Failed save attempts of items that were saved in the end (the notification's "saved after N failed attempts"). */
export const recoveredSaveTries = (rec) => saveErrorList(rec).filter((e) => e.state === "saved").reduce((s, e) => s + e.n, 0);
