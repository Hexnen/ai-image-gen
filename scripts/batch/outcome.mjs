// Batch outcomes for the UI (announcements, digest, badge, timing). Pure: no Foundry imports, testable in Node.
// A record's outcome is derived from the record alone; "seen" is a small map {batchId: state} kept by the caller.

export const HOUR = 3_600_000;
/** Usual Batch turnaround promised by both providers. */
export const TYPICAL_MS = 24 * HOUR;
/** Gemini expires a batch job that is still pending/running 48 h after creation (result files are then gone). */
export const GEMINI_TTL_MS = 48 * HOUR;
/** A record still active after this is closed locally ("No result after 72 h; abandoned locally."). */
export const LOCAL_ABANDON_MS = 72 * HOUR;
/** Warn this long before either deadline. */
export const WARN_BEFORE_MS = 12 * HOUR;
/** Finished (informational) outcomes older than this are not announced any more. */
export const ANNOUNCE_WINDOW_MS = 7 * 24 * HOUR;

const ACTIVE = new Set(["pending", "cancelling", "submitting"]);
/**
 * bughunt r4: a finished record that still holds paid results waiting for "Ponów zapis" (retryable save failures), or
 * that a retry is running on: it must not be evicted for a new partia, and it keeps its slot.
 */
export const holdsRetry = (rec, now = Date.now()) => retryableOf(rec).length > 0 || !!(rec?.retrying && rec.retrying.until > now);
/** States that need the GM to do something; they stay in the badge until resolved. */
export const ACTION_STATES = new Set(["pick", "retry", "expiring"]);
/** States that only inform; they leave the badge once seen. */
export const INFO_STATES = new Set(["done", "partial", "error", "cancelled"]);
/** Display order in the digest. */
export const STATE_ORDER = ["pick", "retry", "expiring", "error", "partial", "cancelled", "done"];

export const retryableOf = (rec) => (rec?.failed ?? []).filter((f) => !!f && f.retry !== false &&
  (f.retry === true || f.stage === "save" || /Upload failed|gave up after \d+ attempts/i.test(String(f.error ?? ""))));

/**
 * The next deadline of an active record: Gemini's 48 h job expiry or the local 72 h abandon, whichever is first.
 * @returns {{at:number, kind:"gemini"|"local"}|null}
 */
export function deadlineOf(rec) {
  if (!rec || !ACTIVE.has(rec.status) || !Number.isFinite(rec.createdAt)) return null;
  const local = rec.createdAt + LOCAL_ABANDON_MS;
  if (rec.provider === "gemini") {
    const g = rec.createdAt + GEMINI_TTL_MS;
    if (g < local) return { at: g, kind: "gemini" };
  }
  return { at: local, kind: "local" };
}

let heldCheck = () => false;
/** batch/now-hold.mjs says which records are still in their own window (this file stays pure). */
export const setHeldCheck = (fn) => { heldCheck = fn; };

/**
 * @returns {{state:"pick"|"retry"|"expiring"|"active"|"done"|"partial"|"error"|"cancelled"|null, action:boolean,
 *   retryable:number, failed:number, deadline:{at:number,kind:string}|null}}
 */
export function outcomeOf(rec, now = Date.now()) {
  const none = { state: null, action: false, retryable: 0, failed: 0, deadline: null };
  if (!rec?.id) return none;
  if (rec.heldBy && heldCheck(rec)) return none;   // a "Now" picture still in its own window (now-hold.mjs)
  const retryable = retryableOf(rec).length;
  const failed = rec.failed?.length ?? 0;
  const out = (state) => ({ state, action: ACTION_STATES.has(state), retryable, failed, deadline: deadlineOf(rec) });
  if (rec.status === "awaiting-pick") return rec.candidates?.length ? out("pick") : out("done");
  if (retryable) return out("retry");
  if (ACTIVE.has(rec.status)) {
    const d = deadlineOf(rec);
    return out(d && d.at - now <= WARN_BEFORE_MS ? "expiring" : "active");
  }
  if (rec.status === "done") return out(failed ? "partial" : "done");
  if (rec.status === "error") return out("error");
  if (rec.status === "cancelled") return out("cancelled");
  return none;
}

/**
 * Records that need attention: every action state, plus informational outcomes the GM has not seen yet
 * (finished within ANNOUNCE_WINDOW_MS). `seen` = {batchId: state}.
 * @returns {{rec:object, state:string, action:boolean}[]}
 */
export function attentionList(records, seen = {}, now = Date.now()) {
  const out = [];
  for (const rec of records ?? []) {
    const o = outcomeOf(rec, now);
    if (!o.state || o.state === "active") continue;
    if (o.action) { out.push({ rec, state: o.state, action: true }); continue; }
    if (seen?.[rec.id] === o.state) continue;
    const t = rec.completedAt ?? rec.createdAt ?? 0;
    if (now - t > ANNOUNCE_WINDOW_MS) continue;
    out.push({ rec, state: o.state, action: false });
  }
  return out.sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
}

/** Count per state + total (the badge number). */
export function countStates(list) {
  const counts = {};
  for (const { state } of list ?? []) counts[state] = (counts[state] ?? 0) + 1;
  return { counts, total: (list ?? []).length };
}

/**
 * New `seen` map after the GM looked at the list: informational outcomes are marked seen; ids no longer listed are
 * dropped (the map stays small). Action states are not marked (they stay until resolved).
 */
export function markSeen(records, seen = {}, now = Date.now()) {
  const next = {};
  for (const rec of records ?? []) {
    const o = outcomeOf(rec, now);
    if (INFO_STATES.has(o.state)) next[rec.id] = o.state;
    else if (seen?.[rec.id]) next[rec.id] = seen[rec.id];
  }
  return next;
}

/**
 * Live changes: which records reached a new announceable state since `last` ({batchId: state}).
 * @returns {{changed:{rec:object,state:string}[], last:object}}
 */
export function diffOutcomes(records, last = {}, now = Date.now()) {
  const changed = [];
  const next = {};
  for (const rec of records ?? []) {
    const o = outcomeOf(rec, now);
    if (!o.state) continue;
    next[rec.id] = o.state;
    if (o.state !== "active" && last[rec.id] !== o.state) changed.push({ rec, state: o.state });
  }
  return { changed: changed.sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state)), last: next };
}

/**
 * Timing of a record for the batches window.
 * @returns {{submittedAt:number|null, ageMs:number|null, expectedBy:number|null, overdue:boolean,
 *   deadline:{at:number,kind:string}|null, finishedAt:number|null, tookMs:number|null}}
 */
export function timingOf(rec, now = Date.now()) {
  const created = Number.isFinite(rec?.createdAt) ? rec.createdAt : null;
  const active = ACTIVE.has(rec?.status);
  const finishedAt = !active && Number.isFinite(rec?.completedAt) ? rec.completedAt : null;
  return {
    submittedAt: created,
    ageMs: created != null ? Math.max(0, now - created) : null,
    expectedBy: active && created != null ? created + TYPICAL_MS : null,
    overdue: active && created != null && now > created + TYPICAL_MS,
    deadline: deadlineOf(rec),
    finishedAt,
    tookMs: finishedAt != null && created != null ? Math.max(0, finishedAt - created) : null
  };
}

/** "3 h", "25 min", "2 d": a short duration (Polish and English share the unit letters). */
export function shortDuration(ms) {
  const m = Math.max(0, Math.floor((Number(ms) || 0) / 60_000));
  if (m < 1) return "<1 min";
  if (m < 60) return `${m} min`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h} h`;
  return `${Math.round(h / 24)} d`;
}

/**
 * What one batch item is, for people: a name, a kind and a document to open.
 * Items for other modules (Talking Heads) carry `meta.payload.{kind, key, actorUuid}`; documents carry `target.uuid`.
 * @param {object} item record item {id, target, meta}
 * @param {{nameOf?:(uuid:string)=>string, kindLabel?:(kind:string, key?:string, item?:object)=>string,
 *   typeLabel?:(typeKey:string)=>string}} [h]
 * @returns {{name:string, kind:string, uuid:string, caller:string}}
 */
export function describeItem(item, h = {}) {
  const meta = item?.meta ?? {};
  const p = meta.payload && typeof meta.payload === "object" ? meta.payload : null;
  const uuid = String(p?.actorUuid ?? item?.target?.uuid ?? "");
  const resolved = uuid && h.nameOf ? String(h.nameOf(uuid) ?? "") : "";
  // 2026-12-14: a depth batch's two lines are told apart by kind (records sent before carry it only in payload.normals /
  // the description, their normals line's name with a " (normals)" suffix)
  const pass = p?.normals === true ? "normals" : meta.description === "depth map" ? "depth" : "";
  const kindId = p?.kind ?? pass;
  if (kindId) {
    return {
      name: resolved || String(meta.name ?? item?.id ?? "").replace(pass === "normals" ? / \(normals\)$/ : /(?!)/, ""),
      kind: h.kindLabel ? String(h.kindLabel(String(kindId), p?.key, item) ?? "") : [kindId, p?.key].filter(Boolean).join(": "),
      uuid, caller: String(meta.caller ?? "")
    };
  }
  if (meta.tile) return { name: resolved || String(meta.name ?? ""), kind: h.kindLabel ? String(h.kindLabel("tile", "", item) ?? "") : "tile", uuid, caller: String(meta.caller ?? "") };
  const kind = meta.typeKey && h.typeLabel ? String(h.typeLabel(meta.typeKey) ?? "") : String(meta.docType ?? "");
  return { name: resolved || String(meta.name ?? item?.id ?? ""), kind, uuid, caller: String(meta.caller ?? "") };
}

/**
 * Items grouped for display: one entry per (name, kind, uuid) with a count ("Miny · Uśmiech ×3" instead of the name
 * repeated per version).
 */
export function groupItems(items, h = {}) {
  const map = new Map();
  for (const it of items ?? []) {
    const d = describeItem(it, h);
    const k = `${d.uuid}|${d.name}|${d.kind}`;
    const g = map.get(k);
    if (g) { g.count++; g.ids.push(it.id); } else map.set(k, { ...d, count: 1, ids: [it.id] });
  }
  return [...map.values()];
}

/** One-line subject of a record ("Miny · Uśmiech, +2"), for toasts. */
export function subjectOf(rec, h = {}, max = 2) {
  const groups = groupItems(rec?.items ?? [], h);
  const parts = groups.slice(0, max).map((g) => [g.name, g.kind].filter(Boolean).join(" · ") + (g.count > 1 ? ` ×${g.count}` : ""));
  const more = groups.length - max;
  return more > 0 ? `${parts.join(", ")}, +${more}` : parts.join(", ");
}

/** The failure reason worth showing for a record (record error first, then the first item error). */
export function reasonOf(rec) {
  if (rec?.error) return String(rec.error);
  const f = (rec?.failed ?? []).find((x) => x?.error);
  return f ? String(f.error) : "";
}
