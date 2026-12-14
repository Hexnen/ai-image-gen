// UX phase 4 (I-3): ai-gen's cell statuses as pure rules (node tests: dev/test-readiness.mjs). The Foundry side that
// gathers the inputs (actor fields, batch records, Now jobs, the depth index) is aigen-columns.mjs.
import { samePath, normPath } from "../history-core.mjs";
import { isStale } from "./registry.mjs";

/** A real picture (not empty, not Foundry's default SVG icons / mystery man). */
export const realImage = (p) => !!normPath(p) && !/^icons\/svg\//.test(normPath(p)) && !/\.svg$/i.test(normPath(p));

const LIVE = ["submitting", "pending", "cancelling"];

/**
 * What ai-gen is doing to one image field of one document right now, from the batch records and the Now jobs:
 *   {state: "running", detail: "pick"|"batch"|"now"} | {state: "error", title} | null (nothing).
 * A batch item counts while its record is live and the item is not ingested yet; a record waiting for a pick counts
 * as running with detail "pick". The newest finished record whose item for this field failed (and nothing newer) is an
 * error, unless the field changed since that record was sent (`current` differs from the item's `expect`).
 */
export function slotActivity({ records = [], nowJobs = [], uuid, field, token = false, current = "" } = {}) {
  if (!uuid) return null;
  for (const j of nowJobs) {
    if (j?.uuid !== uuid) continue;
    const isTok = /\.token$/.test(String(j.typeKey ?? ""));
    if (isTok === token) return { state: "running", detail: "now" };
  }
  let newest = null;
  for (const rec of records) {
    for (const it of rec?.items ?? []) {
      const t = it?.target;
      const hit = t && ((t.uuid === uuid && t.field === field) || (t.also ?? []).some((a) => a?.uuid === uuid && a?.field === field));
      if (!hit) continue;
      if (LIVE.includes(rec.status) && !(rec.ingest?.ids ?? []).includes(it.id)) return { state: "running", detail: "batch" };
      // bughunt r3: only the items waiting in `candidates` are "pick"; the record's applied items are finished, its failed
      // ones are errors (a record without a candidates list keeps the old reading: every item waits)
      if (rec.status === "awaiting-pick" && (!Array.isArray(rec.candidates) || rec.candidates.some((c) => c?.id === it.id))) return { state: "running", detail: "pick" };
      if (!newest || (rec.createdAt ?? 0) > (newest.rec.createdAt ?? 0)) newest = { rec, it };
    }
  }
  if (newest && ["done", "error", "awaiting-pick"].includes(newest.rec.status)) {
    // p4fix R-04: a FINISHED record keeps its failures at the top level (`failed`; `ingest` is cleared when it settles,
    // batch/apply.mjs finishPatch); a record still being ingested has them in `ingest.failed`
    const all = [...(newest.rec.failed ?? []), ...(newest.rec.ingest?.failed ?? [])];
    const failed = all.find((f) => f?.id === newest.it.id) ?? (newest.rec.status === "error" ? { error: newest.rec.error } : null);
    const exp = newest.it.target?.expect;
    if (failed && (exp === undefined || samePath(exp, current))) {
      const error = String(failed.error ?? "").slice(0, 300);
      // the free way out, for the plan and the cell word: a paid picture that did not save ("Ponów zapis"), or a refusal
      // (the same prompt would be refused again: change the description first)
      const code = failed.retry ? "save" : REFUSED_RE.test(error) ? "refused" : "";
      return { state: "error", title: error, ...(code ? { code, detail: code === "save" ? "notSaved" : "refused" } : {}) };
    }
  }
  return null;
}

/** A provider's refusal (moderation / safety) in an error text. */
export const REFUSED_RE = /moderation|SAFETY|PROHIBITED|safety system|content.?policy/i;

/** Portrait: running / error from activity, else ready when the actor has a real image. */
const fromActivity = (a) => ({ state: a.state, detail: a.detail ?? "", title: a.title ?? "", ...(a.code ? { code: a.code } : {}) });

export function portraitState({ img, activity }) {
  if (activity) return fromActivity(activity);
  return { state: realImage(img) ? "ready" : "missing" };
}

/**
 * Token: like the portrait, plus "same" (detail: the token shows the portrait itself) and stale when the token still
 * shows a portrait that has since been replaced (it is in the portrait's history).
 */
export function tokenState({ img, tokenImg, activity, portraitHistory = [] }) {
  if (activity) return fromActivity(activity);
  if (!realImage(tokenImg)) return { state: "missing" };
  if (realImage(img) && samePath(img, tokenImg)) return { state: "ready", detail: "same" };
  if (realImage(img) && portraitHistory.some((h) => samePath(h?.path, tokenImg))) return { state: "stale", detail: "oldPortrait" };
  return { state: "ready" };
}

/**
 * A depth map of an image: n-a when depth is off for the type, missing without the picture or without a map, ready with
 * one; stale when the picture's file was written after the map's file. `imageAt` / `mapAt` = the two files' write times
 * by the server's clock (aigen-columns.mjs fileTime, ms; 0 = unknown: never stale).
 */
export function depthState({ enabled, img, map, imageAt = 0, mapAt = 0 }) {
  if (!enabled) return { state: "n-a", detail: "off" };
  if (!realImage(img) || !map) return { state: "missing" };
  return isStale(mapAt, imageAt) ? { state: "stale", detail: "older" } : { state: "ready" };
}

/**
 * The token's own depth map: n-a when the token shows the portrait (the portrait's map serves it), else the portrait
 * map's rule for the picture the token's map belongs to (`tokenImg`: a Tokenizer-framed token's unframed picture).
 */
export function parallaxState({ enabled, img, tokenImg, map, imageAt, mapAt }) {
  if (enabled && realImage(tokenImg) && realImage(img) && samePath(img, tokenImg)) return { state: "n-a", detail: "same" };
  return depthState({ enabled, img: tokenImg, map, imageAt, mapAt });
}

/** The board / plan approved `approved` for a paid map: its real price may differ by rounding only (p4fix R-18). */
export const withinApproved = (usd, approved) => (Number(usd) || 0) <= (Number(approved) || 0) * 1.02 + 1e-6;
