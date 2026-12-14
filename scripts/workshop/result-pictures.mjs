// 2026-12-14 (owner: "czemu w pracowni nie ma podglądu wyglądu generacji?"): which saved pictures a generation left behind,
// for Pracownia's thumbnails. Pure: no Foundry imports, testable in Node.
// A batch record keeps them as `candidates` (waiting for a pick), `picked` + `pickedId`, `results` ([{id, path}], written by
// the ingest), `recovered` ("Ponów zapis") and `failed[].path` (saved, but not applied). The call log keeps `resultPath`.

/** A picture the browser can show again later (never a memory URL). */
export const keptPath = (p) => (typeof p === "string" && p && !/^(blob:|data:)/i.test(p) ? p : "");

const unique = (list) => [...new Set(list.map(keptPath).filter(Boolean))];

/**
 * The result pictures of `itemIds` of a record, as far as the record itself knows them.
 * @returns {string[]} Data paths ([] = none known; an older record may still have them in history or under `saveTo`)
 */
export function batchResultPaths(rec, itemIds) {
  if (!rec || rec.discarded) return [];
  const ids = new Set(itemIds ?? []);
  const of = (list) => unique((list ?? []).filter((x) => ids.has(x?.id)).map((x) => x.path));
  if (rec.status === "awaiting-pick") return of(rec.candidates);
  if (keptPath(rec.picked)) {
    // `pickedId` says whose the picked file is; a record picked before it: every version of one pick belongs to one target
    const mine = rec.pickedId ? ids.has(rec.pickedId) : !!rec.pick || ids.size >= (rec.items?.length ?? 0);
    if (mine) return [rec.picked];
  }
  const out = unique([...of(rec.results), ...of(rec.recovered), ...of(rec.failed)]);
  return out.length ? out : of(rec.ingest?.candidates);
}

/** [{id, path}] of the ingest's `{id: path}` map, over what the record already lists. */
export function mergeResults(before, byId) {
  const map = new Map((before ?? []).map((x) => [x.id, x.path]));
  for (const [id, path] of Object.entries(byId ?? {})) if (keptPath(path)) map.set(id, path);
  return [...map].map(([id, path]) => ({ id, path }));
}

/**
 * The file saved as `name` among `files` of a folder (a batch item's `saveTo` of an older record: the extension is not
 * stored). Exact stem only.
 */
export function fileOfStem(files, name) {
  const stem = (f) => { let s = String(f).split("/").pop(); try { s = decodeURIComponent(s); } catch { /* as is */ } return s.replace(/\.[a-z0-9]+$/i, ""); };
  return name ? (files ?? []).find((f) => stem(f) === name) ?? "" : "";
}
