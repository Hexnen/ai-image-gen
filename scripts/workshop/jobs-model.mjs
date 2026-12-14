// UX phase 3 (I-1): the job registry behind "Pracownia". Pure: no Foundry imports, testable in Node.
// Every source of generation work is normalised into ONE row shape (describers per source):
//  - batch records (batch/record.mjs; external batches of other modules included) -> one row per target of a record
//  - Now runs in flight in this browser (workshop/now-jobs.mjs)
//  - the call log (history, and recent Now failures that nothing has fixed since)
//  - sources other modules register (api.jobs.register: Talking Heads' own in-browser work)
// The window (pracownia-app.mjs) only filters, groups and renders what comes out of here.
import { outcomeOf, timingOf, describeItem, groupItems, reasonOf } from "../batch/outcome.mjs";
import { spentOf } from "../log-logic.mjs";
import { batchResultPaths, keptPath } from "./result-pictures.mjs";

export const HOUR = 3_600_000;
/** The four views over one list (filter chips). */
export const VIEWS = Object.freeze(["pick", "running", "errors", "history"]);
/** Row states (status pill). */
// approve / waiting (phase 4.2, I-5): a plan's stage "Do akceptacji" (the GM decides, so it sits with the picks) and a
// plan's job that waits for an earlier stage ("⏳ czeka na: Miny")
export const STATES = Object.freeze(["pick", "approve", "running", "waiting", "processing", "expiring", "retry", "error", "partial", "refused", "cancelled", "blocked", "done"]);
const VIEW_OF = {
  pick: "pick", approve: "pick", running: "running", waiting: "running", processing: "running", expiring: "running",
  retry: "errors", error: "errors", partial: "errors", refused: "errors",
  cancelled: "history", blocked: "history", done: "history"
};
export const viewOf = (state) => VIEW_OF[state] ?? "history";
/** Group order: what needs the GM first. */
const VIEW_RANK = { pick: 0, errors: 1, running: 2, history: 3 };
/**
 * Primary action per state (the app turns codes into buttons; "retry" = make it again, with the price shown first).
 * R-12: a cancelled run offers "Ponów" (the natural next step); a run a limit stopped offers the limits.
 */
const ACT_OF = { pick: "pick", running: "check", expiring: "check", processing: "open", retry: "retrySave", error: "retry", partial: "retry", refused: "retry", cancelled: "retry", blocked: "limits", done: "history" };
/** A Now failure stays in Błędy this long unless a later success for the same target and type resolves it. */
export const ERROR_WINDOW_MS = 24 * HOUR;
/** History reads this far back by default, and at most this many runs. */
export const HISTORY_DAYS = 7;
export const HISTORY_CAP = 150;
/**
 * R-11: where "the last N days" starts: local midnight N-1 days ago (today counts as one), the same day boundary the call
 * log's date filter uses, so Pracownia's history and the log opened on that range agree.
 */
export function historyFrom(now = Date.now(), days = HISTORY_DAYS) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - (Math.max(1, days) - 1));
  return d.getTime();
}
/** The same start as a YYYY-MM-DD date (the log window's filter). */
export function historyFromDate(now = Date.now(), days = HISTORY_DAYS) {
  const d = new Date(historyFrom(now, days));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
/** Log kinds that are generation work (builder calls and batch submits are not rows of their own). */
const LOG_KINDS = new Set(["fast", "test", "batch-result", "limit-blocked"]);

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v, max = 200) => String(v ?? "").slice(0, max);

/**
 * What kind of target a uuid is, for the group header: actor, item, tile (an AI Tile on a scene), scene, macro,
 * journal or other ("" = no document; then the group is the module that asked).
 */
export function targetKind(uuid, { tile = false } = {}) {
  const u = String(uuid ?? "");
  if (!u) return "";
  if (tile) return "tile";
  const parts = u.split(".");
  const map = { Actor: "actor", Item: "item", Token: "token", Scene: "scene", Macro: "macro", JournalEntry: "journal", JournalEntryPage: "journal", Tile: "tile", RollTable: "table", Cards: "cards", Playlist: "playlist" };
  // embedded or compendium: the last Document name followed by an id decides (Actor.x.Item.y = item)
  for (let i = parts.length - 2; i >= 0; i--) if (map[parts[i]]) return map[parts[i]];
  return "other";
}

/** Group key of a row: the target document, else the module that asked, else "other". */
export const groupKeyOf = ({ uuid, caller } = {}) => (uuid ? `doc:${uuid}` : caller ? `caller:${caller}` : "other");

function makeRow(r) {
  const state = STATES.includes(r.state) ? r.state : "done";
  const uuid = str(r.uuid, 300);
  const caller = str(r.caller, 80);
  return {
    id: str(r.id, 300),
    source: str(r.source, 80),
    state,
    view: viewOf(state),
    group: {
      key: groupKeyOf({ uuid, caller }),
      uuid,
      name: str(r.name) || "",
      img: str(r.img, 500),
      kind: r.kind ?? targetKind(uuid)
    },
    what: str(r.what, 300),
    detail: str(r.detail, 500),
    detailRaw: str(r.detailRaw, 1000),
    caller,
    cost: num(r.cost),
    costEstimated: !!r.costEstimated,
    // R-02/R-03: money this row really spent (0 = none; estimates of running work are not spend), and what the cost
    // cell means: "spent" (a booked charge), "estimate" (work still running), "none" (nothing was charged: cancelled,
    // failed with no charge, stopped by a limit) or "" (unknown)
    spent: Math.max(0, num(r.spent) ?? 0),
    charge: ["spent", "estimate", "none"].includes(r.charge) ? r.charge : "",
    at: num(r.at) ?? 0,
    timing: r.timing ?? null,
    count: Math.max(1, num(r.count) ?? 1),
    act: r.act === null ? null : str(r.act || ACT_OF[state] || "", 40) || null,
    attention: !!r.attention,
    ref: r.ref ?? {}
  };
}
export { makeRow as row };

// ------------------------------------------------------------------------------------------------ batch records

/**
 * Rows of batch records: one per target (actor, item, scene tile, or the module's own subject for external items).
 * @param {object[]} records  batch records (listBatches)
 * @param {{nameOf?, kindLabel?, typeLabel?, imgOf?:(uuid)=>string, canUndo?:(rec)=>boolean, seen?:object,
 *   retryableIds?:(rec)=>string[]}} [h]
 */
export function batchRows(records, h = {}, now = Date.now()) {
  const out = [];
  for (const rec of records ?? []) {
    if (!rec?.id) continue;
    const o = outcomeOf(rec, now);
    if (!o.state && rec.status !== "submitting") continue;
    const items = Array.isArray(rec.items) ? rec.items : [];
    const total = items.length || 1;
    const failedIds = new Set((rec.failed ?? []).map((f) => f?.id).filter(Boolean));
    const retryIds = new Set(h.retryableIds ? h.retryableIds(rec) : []);
    // one bucket per target: documents by uuid; items without a document by their described name
    const buckets = new Map();
    for (const it of items) {
      const d = describeItem(it, h);
      const k = d.uuid || `name:${d.caller}|${d.name}`;
      const b = buckets.get(k);
      if (b) b.items.push(it); else buckets.set(k, { d, items: [it], tile: !!it?.meta?.tile });
    }
    if (!buckets.size) buckets.set("none", { d: { name: "", kind: "", uuid: "", caller: "" }, items: [], tile: false });
    const timing = timingOf(rec, now);
    const recCost = num(rec.cost ?? rec.ingest?.cost);
    const settled = !["pending", "cancelling", "submitting"].includes(rec.status);
    const from = h.historyFrom ?? historyFrom(now);
    for (const [k, b] of buckets) {
      const ids = b.items.map((i) => i.id);
      const nFailed = ids.filter((id) => failedIds.has(id)).length;
      const nRetry = ids.filter((id) => retryIds.has(id)).length;
      let state;
      if (rec.status === "submitting") state = "running";
      else if (o.state === "pick") state = "pick";
      else if (o.state === "active") state = "running";
      else if (o.state === "expiring") state = "expiring";
      else if (o.state === "retry") state = nRetry || buckets.size === 1 ? "retry" : nFailed ? "partial" : "done";
      else if (rec.status === "error") state = "error";
      else if (rec.status === "cancelled") state = "cancelled";
      else if (nFailed && nFailed >= ids.length) state = /moderation|SAFETY|PROHIBITED/i.test(reasonForIds(rec, ids)) ? "refused" : "error";
      else if (nFailed) state = "partial";
      else state = "done";
      const share = b.items.length / total;
      // R-02: a settled record costs what was booked for it (ingest), never its reserved estimate; only running work
      // shows the estimate (marked "~", and never part of any spend total)
      const booked = recCost != null && recCost > 0 ? recCost * share : 0;
      // the expected price (estimatedDisplay, as the window showed it; older records: the reserved limit, estimatedCost)
      const estOf = num(rec.estimatedDisplay) != null ? rec.estimatedDisplay : rec.estimatedCost;
      const est = num(estOf) != null ? Number(estOf) * share : null;
      const cost = settled ? (booked || (recCost != null || ["cancelled", "error", "refused"].includes(state) ? 0 : null)) : (booked || est);
      const charge = !settled ? "estimate" : booked ? "spent" : cost === 0 ? "none" : "";
      // bugfix H-11: a partly failed target names only what failed (the pictures that came are in Historia)
      const failedItems = state === "partial" ? b.items.filter((it) => failedIds.has(it.id)) : [];
      const groups = groupItems(failedItems.length ? failedItems : b.items, h);
      // one kind for one target = versions of the same image ("Portret · 3 wersje"); several kinds are listed with counts
      const what = groups.length === 1 ? groups[0].kind : groups.map((g) => g.kind + (g.count > 1 ? ` ×${g.count}` : "")).filter(Boolean).join(", ");
      const failText = state === "error" || state === "partial" || state === "refused" || state === "cancelled" || state === "retry"
        ? (rec.error ? String(rec.error) : reasonForIds(rec, ids) || reasonOf(rec)) : "";
      const at = settled ? (rec.completedAt ?? rec.createdAt ?? 0) : (rec.createdAt ?? 0);
      // R-11: settled history older than the history window is the full log's business, not "the last 7 days"
      if (viewOf(state) === "history" && at < from) continue;
      let act = ACT_OF[state];
      // R-01: undo acts on THIS target's items only, and only where they can still be undone
      if (state === "done" && h.canUndo?.(rec, ids)) act = "undo";
      out.push(makeRow({
        id: `batch:${rec.id}:${k}`,
        source: "batch",
        state,
        uuid: b.d.uuid,
        name: b.d.name || (b.d.uuid && h.nameOf ? h.nameOf(b.d.uuid) : ""),
        img: b.d.uuid && h.imgOf ? h.imgOf(b.d.uuid) : "",
        kind: b.d.uuid ? targetKind(b.d.uuid, { tile: b.tile }) : "",
        what,
        detail: failText,
        caller: b.d.caller,
        cost,
        costEstimated: !settled,
        spent: settled ? booked : 0,
        charge,
        at,
        timing: { ...timing, mode: rec.nowHold ? "now" : "batch", provider: rec.provider, model: rec.model },
        count: groups.length === 1 ? (failedItems.length || b.items.length) : 1,
        act,
        // action states always; failures until the GM has seen them (same rule as the badge: batch/outcome.mjs)
        attention: o.action || (["error", "partial", "refused"].includes(state) && h.seen?.[rec.id] !== o.state &&
          now - (rec.completedAt ?? rec.createdAt ?? 0) <= 7 * 24 * HOUR),
        ref: { batchId: rec.id, itemId: ids[0] ?? "", itemIds: ids, paths: batchResultPaths(rec, ids) }
      }));
    }
  }
  return out;
}

function reasonForIds(rec, ids) {
  const set = new Set(ids);
  const f = (rec?.failed ?? []).find((x) => x?.error && set.has(x.id));
  return f ? String(f.error) : "";
}

// ------------------------------------------------------------------------------------------------ Now runs

/**
 * Rows of Now runs in flight in this browser.
 * @param {{id, uuid?, name?, img?, typeKey?, typeLabel?, caller?, count?, estimate?, startedAt?}[]} jobs
 * @param {{ownedCallers?:Set<string>}} [o]  callers whose own registered source describes their Now work (not shown twice)
 */
export function nowRows(jobs, { ownedCallers = new Set() } = {}) {
  const out = [];
  for (const j of jobs ?? []) {
    if (!j?.id) continue;
    if (j.caller && ownedCallers.has(j.caller)) continue;
    out.push(makeRow({
      id: `now:${j.id}`, source: "now", state: "running",
      uuid: j.uuid, name: j.name, img: j.img, kind: j.uuid ? targetKind(j.uuid) : "",
      what: j.typeLabel || j.typeKey || "", caller: j.caller,
      cost: j.estimate, costEstimated: true, charge: "estimate", at: j.startedAt, count: j.count,
      timing: { mode: "now", startedAt: num(j.startedAt) },
      // R-12: a run in flight can be stopped from here (the job carries its own cancel); "open" brings back its window
      act: j.cancellable ? "cancel" : j.uuid ? "open" : null, ref: { nowId: j.id, uuid: str(j.uuid, 300) }
    }));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ call log

/**
 * History rows from the call log, one per RUN (the versions of one Now run share a timestamp; batch results are one
 * row per batch and target). Batch results of records that are still listed are skipped (the record row covers them).
 * A Now failure is in Błędy while it is recent and no later success for the same target and type exists.
 * @param {object[]} entries  log entries, newest first
 * @param {{now?:number, days?:number, cap?:number, listedBatchIds?:Set<string>, typeLabel?:(k)=>string,
 *   imgOf?:(uuid)=>string, nameOf?:(uuid)=>string, ownedCallers?:Set<string>}} [o]
 */
export function logRows(entries, o = {}) {
  const now = o.now ?? Date.now();
  const from = o.from ?? historyFrom(now, o.days ?? HISTORY_DAYS);
  const cap = o.cap ?? HISTORY_CAP;
  const listed = o.listedBatchIds ?? new Set();
  const runs = new Map();
  for (const e of entries ?? []) {
    if (!e || !LOG_KINDS.has(e.kind)) continue;
    if (e.status === "pending") continue;
    const t = Date.parse(e.ts);
    if (!Number.isFinite(t) || t < from || t > now + 60_000) continue;
    if (e.kind === "batch-result" && e.batchId && listed.has(e.batchId)) continue;
    const who = e.docUuid || `name:${e.caller ?? ""}|${e.docName ?? ""}`;
    const key = e.kind === "batch-result" ? `b|${e.batchId}|${who}` : `${e.kind}|${who}|${e.typeKey ?? ""}|${e.ts}`;
    let r = runs.get(key);
    if (!r) {
      if (runs.size >= cap) continue;
      runs.set(key, r = { key, entries: [], t, kind: e.kind, uuid: e.docUuid ?? "", name: e.docName ?? "", typeKey: e.typeKey ?? "", caller: e.caller ?? "" });
    }
    r.entries.push(e);
    r.t = Math.max(r.t, t);
  }
  // latest success per target+type (resolves earlier failures)
  const okAt = new Map();
  for (const r of runs.values()) {
    if (r.entries.some((e) => e.status === "ok")) {
      const k = `${r.uuid || r.name}|${r.typeKey}`;
      okAt.set(k, Math.max(okAt.get(k) ?? 0, r.t));
    }
  }
  const out = [];
  for (const r of runs.values()) {
    const ok = r.entries.filter((e) => e.status === "ok").length;
    const blocked = r.entries.some((e) => e.status === "blocked");
    const cancelled = r.entries.length && r.entries.every((e) => e.status === "cancelled");
    // R-03: a run the limits stopped never reached a provider: not a failure, nothing spent
    const stopped = r.kind === "limit-blocked" || (r.entries.length && r.entries.every((e) => e.status === "blocked"));
    let state = ok ? (ok < r.entries.length ? "partial" : "done") : stopped ? "blocked" : cancelled ? "cancelled" : "error";
    const firstErr = r.entries.find((e) => e.error)?.error ?? "";
    if (state === "error" && /moderation|SAFETY|PROHIBITED|safety system/i.test(firstErr)) state = "refused";
    const resolved = (okAt.get(`${r.uuid || r.name}|${r.typeKey}`) ?? 0) > r.t;
    const recent = now - r.t <= ERROR_WINDOW_MS;
    const owned = r.caller && o.ownedCallers?.has(r.caller);
    // a failure counts in Błędy only while recent and unresolved; owned callers report their own failures
    const failing = state === "error" || state === "refused" || state === "partial";
    const viewState = failing && (!recent || resolved || owned) ? "done" : state;
    // R-02/R-03: the cost shown and summed is what the run spent (log-logic spentOf, the call log's own rule)
    const spent = r.entries.reduce((s, e) => s + spentOf(e), 0);
    const estimated = r.entries.some((e) => spentOf(e) > 0 && e.costKind === "estimated");
    const charge = spent > 0 ? "spent" : state === "done" ? "" : "none";
    const typeLabel = r.typeKey && o.typeLabel ? o.typeLabel(r.typeKey) : r.typeKey;
    const row = makeRow({
      id: `log:${r.key}`, source: "log", state,
      uuid: r.uuid, name: (r.uuid && o.nameOf?.(r.uuid)) || r.name, img: r.uuid && o.imgOf ? o.imgOf(r.uuid) : "",
      kind: r.uuid ? targetKind(r.uuid) : "",
      what: typeLabel, detail: failing ? firstErr : "", caller: r.caller,
      cost: spent || (charge === "none" ? 0 : null), costEstimated: estimated, spent, charge, at: r.t, count: r.entries.length,
      timing: { mode: r.kind === "batch-result" ? "batch" : "now", finishedAt: r.t, provider: r.entries[0]?.provider, model: r.entries[0]?.model,
        durationMs: r.kind === "batch-result" ? null : Math.max(...r.entries.map((e) => Number(e.durationMs) || 0)) },
      act: state === "blocked" ? "limits"
        : (failing && viewState !== "done") || state === "cancelled" ? (r.uuid ? "retry" : "log")
          : r.uuid ? "history" : "log",
      attention: false,
      // held: estimates the limits keep for cancelled / timed-out requests the provider may still bill (not spend)
      ref: { logIds: r.entries.map((e) => e.id).filter(Boolean), blocked, kind: r.kind,
        paths: [...new Set(r.entries.map((e) => keptPath(e.resultPath)).filter(Boolean))],
        // bugfix H-01: "Ponów" reopens the run's own slot (token / both) and placed token
        typeKey: r.typeKey, target: r.entries.find((e) => e.target)?.target ?? "", tokenUuid: r.entries.find((e) => e.tokenUuid)?.tokenUuid ?? "",
        held: r.entries.reduce((s, e) => s + (!spentOf(e) && e.costKind === "estimated" && e.status !== "blocked" && e.kind !== "limit-blocked" ? Number(e.cost) || 0 : 0), 0) }
    });
    // keep the real outcome on the pill but move settled failures to Historia
    if (failing && viewState === "done") row.view = "history";
    out.push(row);
  }
  return out.sort((a, b) => b.at - a.at);
}

// ------------------------------------------------------------------------------------------------ registered sources

/**
 * Normalise what a registered source returned (api.jobs.register). Unknown states become "running" when `busy`
 * is set, else "done"; a source can only point at its own `act` handler ("source"), never at ai-gen's actions.
 * @param {string} sourceId
 * @param {object[]} raw  [{id, uuid?, name?, img?, kind?, what, state, detail?, cost?, at?, actionLabel?}]
 */
export function sourceRows(sourceId, raw) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const r of raw.slice(0, 200)) {
    if (!r || r.id == null) continue;
    const state = STATES.includes(r.state) ? r.state : r.busy ? "processing" : "done";
    out.push(makeRow({
      id: `src:${sourceId}:${r.id}`, source: sourceId, state,
      uuid: r.uuid, name: r.name, img: r.img, kind: r.kind ?? (r.uuid ? targetKind(r.uuid) : ""),
      what: r.what, detail: r.detail, caller: str(r.caller, 80) || sourceId, cost: r.cost, costEstimated: r.costEstimated !== false,
      at: r.at, count: r.count, timing: { mode: str(r.mode, 20) || "now", startedAt: num(r.at) },
      act: r.actionLabel ? "source" : null, attention: !!r.attention || ["error", "refused", "retry"].includes(state),
      ref: { sourceId, rowId: String(r.id), actionLabel: str(r.actionLabel, 80), primary: !!r.primary,
        // `thumb`: the picture this row made (Pracownia shows it)
        paths: keptPath(r.thumb) ? [str(r.thumb, 500)] : [],
        ...(r.fold && str(r.fold.uuid, 300) ? { fold: { uuid: str(r.fold.uuid, 300), since: num(r.fold.since) ?? 0,
          ...(str(r.fold.batchId, 80) ? { batchId: str(r.fold.batchId, 80) } : {}) } } : {}) }
    }));
  }
  return out;
}

/** How far before a plan job was sent an owner's failure row may date and still be that job's failure. */
export const FOLD_SLACK_MS = 60 * 1000;

/**
 * p4fix R-08: one failure, one row. A plan's failed job (a source row with `ref.fold`) and the owner's own failure row
 * for the same document (the batch record's or the Now log's) are the same failure: the owner's row folds into the
 * plan's, so Błędy lists it once, with the plan's "Zdecyduj…" (whose retry shows its price and is never the default).
 * The owner's free way out survives: a "Save again" (retrySave) becomes the plan row's second button (`ref.alt`).
 * Changes `rows` in place (it carries extra properties) and returns it.
 */
export function foldPlanFailures(rows, settled = []) {
  // bugfix H-11: an owner module's own row for an item of a partia (`fold.batchId`: "Odrzucone · Mina: Złość") and the
  // partia's row for the same target ("Częściowy błąd · …") are one failure: the owner's row (it names the item) stays,
  // the partia's row goes, keeping its free "Save again" as the second button
  const ownerFold = (r) => !!r.ref?.fold?.batchId;
  const planFold = (r) => !!r.ref?.fold && !r.ref.fold.batchId;
  const gone = new Set();
  for (const f of rows) {
    if (!ownerFold(f) || f.view !== "errors") continue;
    for (const r of rows) {
      if (r === f || r.source !== "batch" || r.view !== "errors" || r.ref?.batchId !== f.ref.fold.batchId || r.group.uuid !== f.group.uuid) continue;
      gone.add(r);
      if (r.act === "retrySave" && !f.ref.alt) f.ref.alt = { act: "retrySave", batchId: r.ref.batchId };
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) if (gone.has(rows[i])) rows.splice(i, 1);
  // bugfix H-05: a failure the GM already decided in a plan (paid again or skipped) never comes back in Błędy: the
  // owner's rows of that attempt (same actor, from the send until the decision) move to Historia with their outcome
  for (const s of Array.isArray(settled) ? settled : []) {
    for (const r of rows) {
      if (r.view !== "errors" || planFold(r) || !r.group?.uuid || r.group.uuid !== s.uuid) continue;
      if (!r.at || r.at < (s.since || 0) - FOLD_SLACK_MS || r.at > s.until + FOLD_SLACK_MS) continue;
      r.view = "history";
      r.attention = false;
      r.settled = true;
    }
  }
  const folds = rows.filter((r) => planFold(r) && r.view === "errors");
  if (!folds.length) return rows;
  const drop = new Set();
  for (const f of folds) {
    for (const r of rows) {
      if (r === f || drop.has(r) || planFold(r) || r.view !== "errors" || r.group.uuid !== f.ref.fold.uuid) continue;
      if (r.at && r.at < (f.ref.fold.since || 0) - FOLD_SLACK_MS) continue;   // an older failure of its own
      drop.add(r);
      if (r.act === "retrySave" && !f.ref.alt) f.ref.alt = { act: "retrySave", batchId: r.ref?.batchId ?? "" };
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) if (drop.has(rows[i])) rows.splice(i, 1);
  return rows;
}

// ------------------------------------------------------------------------------------------------ board

/** Count of rows per view (the chip numbers). */
export function viewCounts(rows) {
  const c = { pick: 0, running: 0, errors: 0, history: 0 };
  for (const r of rows ?? []) c[r.view] = (c[r.view] ?? 0) + 1;
  return c;
}

/** The view to open on: the first that needs the GM (pick, errors), else running, else history. */
export function defaultView(counts) {
  if (counts.pick) return "pick";
  if (counts.errors) return "errors";
  if (counts.running) return "running";
  return "history";
}

/**
 * Rows of one view grouped by target, groups sorted by need (pick, errors, running, history) then recency.
 * @returns {{key, uuid, name, img, kind, caller, rows:object[], cost:number, costEstimated:boolean, at:number}[]}
 */
export function groupRows(rows, view = null, { query = "" } = {}) {
  const q = String(query ?? "").trim().toLowerCase();
  const map = new Map();
  for (const r of rows ?? []) {
    if (view && r.view !== view) continue;
    if (q && !`${r.group.name}\n${r.what}\n${r.detail}\n${r.caller}`.toLowerCase().includes(q)) continue;
    let g = map.get(r.group.key);
    if (!g) map.set(r.group.key, g = { key: r.group.key, uuid: r.group.uuid, name: r.group.name, img: r.group.img, kind: r.group.kind, caller: r.caller, rows: [], cost: 0, costEstimated: false, at: 0, rank: 9 });
    if (!g.name && r.group.name) g.name = r.group.name;
    if (!g.img && r.group.img) g.img = r.group.img;
    g.rows.push(r);
    // R-02: a group adds what its rows spent; running work adds its estimate (then the sum is marked "~")
    if (r.charge === "estimate") { g.cost += r.cost ?? 0; g.costEstimated = true; }
    else if (r.spent) { g.cost += r.spent; if (r.costEstimated) g.costEstimated = true; }
    g.at = Math.max(g.at, r.at);
    g.rank = Math.min(g.rank, VIEW_RANK[r.view] ?? 9);
  }
  const groups = [...map.values()];
  for (const g of groups) g.rows.sort((a, b) => (VIEW_RANK[a.view] - VIEW_RANK[b.view]) || (b.at - a.at));
  return groups.sort((a, b) => (a.rank - b.rank) || (b.at - a.at));
}

/**
 * Summary of the history window: the runs listed in Historia, and the money spent on image generation in the same days.
 * R-02/R-03/R-11: the money is the call log's own spend rule (spentOf) over the log entries of the window, so it equals
 * the call log's "spent" for that date range (minus builder text calls, which are not image generation). Estimates,
 * limit blocks and the reservations of running or cancelled batches are never in it. Without `entries` it sums the
 * rows' own `spent` (tests, a log that could not be read).
 * @param {object[]} rows
 * @param {{entries?:object[], from?:number, now?:number}} [o]
 */
export function historySummary(rows, { entries, from, now = Date.now() } = {}) {
  let n = 0, cost = 0;
  for (const r of rows ?? []) if (r.view === "history") { n++; if (!entries) cost += r.spent ?? 0; }
  if (entries) {
    const start = from ?? historyFrom(now);
    for (const e of entries) {
      if (!e || !LOG_KINDS.has(e.kind)) continue;
      const t = Date.parse(e.ts);
      if (!Number.isFinite(t) || t < start || t > now + 60_000) continue;
      cost += spentOf(e);
    }
  }
  return { runs: n, cost };
}
