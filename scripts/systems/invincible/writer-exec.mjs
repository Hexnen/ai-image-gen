// Invincible in-place writer, EXECUTION half (C7, 2026-11-30: split out of writer.mjs along the plan / execute seam; the
// contract in writer.mjs's header still holds, createWriter is the only entry). Everything here runs inside the closure
// createWriter builds: `D` (deps with defaults), `planInternal` (the pure planner) and writer.mjs's private helpers are
// passed in; exported constants come from writer.mjs (an import cycle used only at call time).
import { MODULE_ID, JOURNAL_PATH, LOCK_PATH, PU_LOCK_PATH, LOCK_TTL, CREATE_PHASES, BUILT_RUN, BUILT_FOR, undoPathAllowed, undoRunTrusted, cleanText } from "./writer.mjs";
import { getPath, unsavedFrom } from "./reader.mjs";
import { clone, fingerprint, readJournal, pruneJournal, findRun, selectEntries, driftOf, laterTouches, undoOrder, describeRun, restoreTarget, movePlan, UNDO_TTL } from "./undo.mjs";
import { dropKey } from "../../sync/doc-write.mjs";
import { lockHolder, lockLeases, puClock } from "./write-lock.mjs";

/** -> { apply, undo, undoStatus } over the writer's deps `D` and planner (see createWriter). */
export function createWriterExec(D, { planInternal, safeLive, listOf, srcOf, docName, msg, same, worldItemOfRun, ID_RE }) {
  const inflight = new Set();

  /* -------------------------------------------------------------- lock (one write per actor, across clients)
   * Cleanup AIG-2 (2026-12-02): the actor's lock is a moinen-sync S7 lease at LOCK_PATH ({page, user, until, gen, born}; before:
   * {runId, userId, at} judged by this computer's Date.now, R4-32): a crashed tab of this GM frees it at once (S1), another user's
   * lease lives until `until` (LOCK_TTL) or until that user leaves. An old-shape record (written before the update) still blocks
   * for its TTL. Plus-ultra's chargen lock is read in both its shapes, its old one by ITS clock (puClock: it wrote world uptime,
   * this side compared it with Date.now, so a fresh chargenLock never blocked here). */
  const leases = () => D.lease ?? lockLeases();
  const puNow = () => (D.puNow ? D.puNow() : puClock(() => D.now()));
  const puHolder = (doc) => lockHolder(doc, PU_LOCK_PATH, { ttl: LOCK_TTL, now: puNow, lease: leases() });
  async function withLock(doc, fn) {
    const key = doc.uuid ?? doc.id;
    if (inflight.has(key)) return busy(doc, D.userName(D.userId()));
    const mine = lockHolder(doc, LOCK_PATH, { ttl: LOCK_TTL, now: () => D.now(), lease: leases() });
    if (mine) return busy(doc, D.userName(mine.user));
    const pu = puHolder(doc);
    if (pu) return busy(doc, D.userName(pu.user));
    inflight.add(key);
    let lease = null;
    try {
      if (docName(doc) === "Actor") {
        // settle 0 in the lease, then our own wait (D.sleep: the tests' seam) and a check on a current copy: the same rule as
        // claim(settleMs) (the later of two claims wins on the server; both read the winner back), plus the re-check below
        lease = leases()(doc, LOCK_PATH, { ttl: LOCK_TTL, settleMs: 0 });
        let got = await lease.claim();
        if (got && D.lockSettle) { await D.sleep(D.lockSettle); got = await lease.check(); }
        if (!got) {
          const cur = lease.current();
          return busy(doc, D.userName(cur.live ? cur.rec?.user : D.userId()));
        }
        // bughunt r5: plus-ultra's chargen apply checks only its own flag, so a chargenLock that landed during our settle
        // wait means both runs passed their first check; we back off (the finally releases our lease)
        const pu2 = puHolder(doc);
        if (pu2) return busy(doc, D.userName(pu2.user));
      }
      return await fn();
    } finally {
      inflight.delete(key);
      if (lease) {
        try { await lease.release(); }
        catch (e) { D.log?.warn?.("moinens-ai-gen | writer: could not release the lock", e); }
      }
    }
  }
  const busy = (doc, by) => fail("write.busy", `"${doc.name}" is being written by ${by}; try again in a moment.`, { busy: true });
  function fail(code, message, extra = {}) {
    return { ok: false, runId: null, plan: null, errors: [msg(code, message, extra.errorExtra ?? {})], warnings: [], created: [], updated: [], deleted: [], idMap: {}, message, ...Object.fromEntries(Object.entries(extra).filter(([k]) => k !== "errorExtra")) };
  }
  function guard(doc) {
    if (!D.isGM()) return fail("user.notGM", "Only the GM writes with the builder.");
    if (!doc) return fail("doc.missing", "No document.");
    if (doc.pack || doc.compendium?.locked || doc.isOwner === false) return fail("doc.readOnly", `"${doc.name}" cannot be written (compendium, locked or not owned).`);
    const unsaved = unsavedFrom(docName(doc) === "Item" ? { _source: srcOf(doc), items: [] } : doc, safeLive(doc));
    if (unsaved.length) return fail("sheet.unsaved", `The open sheet of "${doc.name}" has unsaved input (${unsaved.map((u) => u.path).join(", ")}): save or discard it first.`, { unsaved });
    return null;
  }

  /* -------------------------------------------------------------- stale check (spec 7.5 point 5, B6) */
  function staleCheck(p, expect, doc) {
    const out = [];
    const exp = expect?.items ?? {};
    const items = new Map(listOf(doc.items).map((i) => [String(srcOf(i)._id ?? i.id), srcOf(i)]));
    for (const [id, e] of Object.entries(exp)) {
      const s = docName(doc) === "Item" ? (String(srcOf(doc)._id ?? doc.id) === id ? srcOf(doc) : null) : items.get(id);
      if (!s) out.push({ itemId: id, name: e?.name ?? id, why: "missing" });
      else if (fingerprint(s) !== e?.fp) out.push({ itemId: id, name: s.name, why: "changed" });
    }
    for (const id of Object.keys(p.expect.items)) if (!(id in exp)) out.push({ itemId: id, name: p.expect.items[id].name, why: "not in preview" });
    const seenDel = new Set(expect?.deletes ?? []);
    for (const id of p.expect.deletes) if (!seenDel.has(id) && !out.some((o) => o.itemId === id)) out.push({ itemId: id, name: items.get(id)?.name ?? id, why: "not in preview" });
    for (const [path, v] of Object.entries(expect?.actor ?? {})) if (!same(getPath(srcOf(doc), path) ?? null, v)) out.push({ itemId: null, name: path, why: "changed" });
    return out;
  }

  /* -------------------------------------------------------------- apply */
  async function apply(doc, proposal, opts = {}) {
    const g = guard(doc);
    if (g) return g;
    return withLock(doc, () => applyLocked(doc, proposal, opts));
  }
  async function applyLocked(doc, proposal, opts = {}) {
    const { confirmed = false, expect = null, profile, only, allowVitals = false, onStage = null, label = "" } = opts;
    const stage = (s) => { try { onStage?.(s); } catch { /* progress callbacks never break a write */ } };
    // rank + profile reach the replace -> ops conversion too (a creation build without reputation gets the rank's value, P1-F)
    const { plan: p, exec } = await planInternal(doc, proposal, { only, deselect: opts.deselect, allowVitals, rank: opts.rank, profile });
    const base = { ok: false, runId: null, plan: p, errors: p.errors, warnings: p.warnings, created: [], updated: [], deleted: [], idMap: {} };
    if (!p.ok) return { ...base, message: p.errors[0]?.message ?? "invalid" };
    if (typeof D.validate === "function") {
      let v = null;
      const deselect = Array.isArray(only) ? p.ops.map((o) => o.opId).filter((id) => !only.includes(id)).concat(p.dropped.map((d) => d.opId)) : (opts.deselect ?? undefined);
      try { v = await D.validate(doc, proposal, { profile, rank: opts.rank, deselect, skipPlan: true, only, allowVitals }); }
      catch (e) { v = { ok: false, errors: [msg("validate.failed", String(e?.message ?? e))] }; }
      // the validator's budget (before / after the ops) rides on every later result (W2-7: the concise apply result shows it)
      if (v?.budget) base.budget = v.budget;
      if (v && v.ok === false) return { ...base, validation: v, errors: v.errors ?? [], message: v.errors?.[0]?.message ?? "validation failed" };
      // W3-2 (was P1-G, rank.defaulted only): the validator's warnings ride on the result, each once (same code + op + message)
      const seen = new Set(p.warnings.map((w) => `${w.code}|${w.opId ?? ""}|${w.message}`));
      for (const w of v?.warnings ?? []) {
        if (!w?.code) continue;
        // W5-A-3: the writer writes a replace's talents in the proposal's order, so the validator's role shift (projected with
        // kept talents in place) does not happen
        if (w.code === "talent.role.shift" && exec?.orderKnown) continue;
        const m = { ...w, message: w.message ?? (w.code === "rank.defaulted" ? "No rank given: validated as the default rank." : w.code) };
        const k = `${m.code}|${m.opId ?? ""}|${m.message}`;
        if (!seen.has(k)) { seen.add(k); p.warnings.push(m); }
      }
    }
    if (expect) {
      const stale = staleCheck(p, expect, doc);
      if (stale.length) {
        const names = stale.map((s) => `"${s.name}" (${s.why})`).join(", ");
        const e = msg("plan.stale", `Changed since the preview: ${names}. Nothing was written; preview again.`, { names: stale.map((s) => s.name) });
        return { ...base, stale, errors: [e], message: e.message };
      }
    }
    if (p.destructive && confirmed !== true) {
      const e = msg("plan.needConfirm", `This removes or replaces ${p.deletes.length + p.swaps.length} item(s); confirm to apply.`);
      return { ...base, needsConfirm: true, errors: [e], message: e.message };
    }
    const runId = D.randomID();
    p.runId = runId;
    const run = { runId, at: D.now(), by: D.userId(), label: cleanText(label, 120), ops: [] };
    // bughunt r3: a "newItem" (world item) plan from an actor drawer has only exec.world (planItemDoc): the item path writes it;
    // its journal entry lands on the actor, and undo deletes the world item (worldItemOfRun)
    if (docName(doc) === "Item" || exec?.world) return execItemDoc(doc, p, exec, run, base);
    // W5-A-2: the collection order before the run; undo and rollback put the items back in it (talent roles hang on it)
    run.order = listOf(doc.items).map((i) => String(srcOf(i)._id ?? i.id));
    let reordered = [];
    const idMap = {};
    const created = [], updated = [], deleted = [];
    let phase = "start";
    // W3-1 (F0): every add gets its id BEFORE writing and is created with keepId. The v14 server returns (and, without keepId,
    // inserts) created documents in completion order, so mapping the returned array by index could swap ids; with keepId the
    // server keeps the given order, which is also the talents' collection order (their roles, W2-3).
    const newIds = {};
    {
      const taken = new Set(listOf(doc.items).map((i) => String(srcOf(i)._id ?? i.id)));
      for (const a of exec.adds) {
        let id = null;
        for (let k = 0; k < 20 && !id; k++) { const c = String(D.randomID() ?? ""); if (ID_RE.test(c) && !taken.has(c)) id = c; }
        if (!id) { do id = Array.from({ length: 16 }, () => "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[Math.floor(Math.random() * 62)]).join(""); while (taken.has(id)); }
        taken.add(id); newIds[a.opId] = id;
      }
    }
    try {
      // 1. creates, phase by phase, links to earlier adds resolved through the pre-assigned ids (only once written)
      for (const types of CREATE_PHASES) {
        const batch = exec.adds.filter((a) => types.includes(a.type));
        if (!batch.length) continue;
        phase = `create ${types.join("/")}`; stage(phase);
        const data = batch.map((a) => {
          const d = { ...clone(a.data), _id: newIds[a.opId] };
          for (const f of ["powerSource", "power"]) { const t = d.system?.[f]; if (typeof t === "string" && t.startsWith("+")) { const real = idMap[t.slice(1)]; if (!real) throw new Error(`link to ${t} unresolved`); d.system[f] = real; } }
          return d;
        });
        const docs = listOf(await doc.createEmbeddedDocuments("Item", data, { keepId: true }));
        const back = new Set(docs.map((d) => String(d?.id ?? d?._id ?? "")));
        // record what exists before checking, so a rollback deletes every item this batch did write
        for (const a of batch) {
          const id = newIds[a.opId];
          const it = doc.items?.get?.(id);
          if (!it && !back.has(id)) continue;
          idMap[a.opId] = id; created.push(id);
          run.ops.push({ opId: a.opId, kind: "add", itemId: id, type: a.type, name: it?.name ?? a.data.name, before: null, after: null, ...(a.dependsOn ? { dependsOn: a.dependsOn } : {}) });
        }
        const ours = new Set(batch.map((a) => newIds[a.opId]));
        for (const d of docs) { const id = String(d?.id ?? d?._id ?? ""); if (id && !ours.has(id)) run.ops.push({ opId: "_foreign", kind: "add", itemId: id, type: d.type ?? "", name: d.name ?? id, before: null, after: null }); }
        const missing = batch.filter((a) => !idMap[a.opId]);
        if (missing.length || docs.length !== batch.length) throw new Error(`created items do not match the requested ids (${missing.map((a) => a.opId).join(", ") || `${docs.length} of ${batch.length}`})`);
      }
      // 2. level swaps of split powers: same id, keepId
      for (const s of exec.swaps) {
        phase = "swap"; stage(phase);
        const it = doc.items.get(s.itemId);
        const before = clone(srcOf(it));
        const entry = { opId: s.opId, kind: "swap", itemId: s.itemId, type: before.type, name: before.name, before, after: null };
        run.ops.push(entry);
        await doc.deleteEmbeddedDocuments("Item", [s.itemId]);
        const data = { ...clone(s.data), _id: s.itemId };
        const t = data.system?.powerSource;
        if (typeof t === "string" && t.startsWith("+")) data.system.powerSource = idMap[t.slice(1)] ?? "";
        await doc.createEmbeddedDocuments("Item", [data], { keepId: true });
        updated.push(s.itemId);
      }
      // 3. item updates (one call)
      if (exec.updates.length) {
        phase = "update"; stage(phase);
        const rows = [];
        for (const u of exec.updates) {
          const before = clone(srcOf(doc.items.get(u.itemId)));
          const row = { _id: u.itemId };
          for (const [k, v] of Object.entries(u.update)) row[k] = (typeof v === "string" && v.startsWith("+") && (k === "system.powerSource" || k === "system.power")) ? (idMap[v.slice(1)] ?? "") : v;
          rows.push(row);
          run.ops.push({ opId: u.opId, kind: "update", itemId: u.itemId, type: before.type, name: before.name, before, paths: u.paths, after: null });
        }
        await doc.updateEmbeddedDocuments("Item", rows);
        updated.push(...exec.updates.map((u) => u.itemId));
      }
      // 4. removals incl. cascade (one call)
      if (exec.removes.length) {
        phase = "remove"; stage(phase);
        const ids = [];
        for (const r of exec.removes) {
          const it = doc.items.get(r.itemId);
          if (!it) continue;
          run.ops.push({ opId: r.opId, kind: "remove", itemId: r.itemId, type: r.type, name: r.name, before: clone(srcOf(it)), after: null, ...(r.cascadeOf ? { cascadeOf: r.cascadeOf } : {}) });
          ids.push(r.itemId);
        }
        if (ids.length) { await doc.deleteEmbeddedDocuments("Item", ids); deleted.push(...ids); }
      }
      // 4b. W5-A-3: talents into the replace proposal's order (re-created with keepId and their current source, minimal set)
      if (exec.order) {
        phase = "order"; stage(phase);
        const real = (id) => (id.startsWith("+") ? idMap[id.slice(1)] ?? null : id);
        const talents = listOf(doc.items).map(srcOf).filter((s) => s.type === "talent").map((s) => String(s._id));
        const desired = [...new Set(exec.order.desired.map(real).filter((id) => id && talents.includes(id)))];
        desired.push(...talents.filter((id) => !desired.includes(id)));
        const { move } = movePlan(talents, desired);
        if (move.length) {
          const data = move.map((id) => clone(srcOf(doc.items.get(id))));
          run.ops.push({ opId: "_order", kind: "order", itemId: null, type: "talent", name: "talent order", ids: move, before: data, after: null });
          await doc.deleteEmbeddedDocuments("Item", move);
          await createKeep(doc, data);
          reordered = move.map((id) => { const r = p.reorders.find((x) => (x.id ?? idMap[x.opId]) === id); return { itemId: id, name: doc.items.get(id)?.name ?? r?.name ?? id, ...(r?.from ? { from: r.from } : {}), ...(r?.to ? { to: r.to } : {}) }; });
        }
      }
      // 5. actor fields (one call)
      if (exec.actor.length) {
        phase = "actor"; stage(phase);
        const upd = {};
        for (const a of exec.actor) {
          const before = {};
          for (const path of a.paths) before[path] = clone(getPath(srcOf(doc), path)) ?? null;
          run.ops.push({ opId: a.opId, kind: "actor", itemId: null, type: "actor", name: doc.name, paths: a.paths, before, after: clone(a.set) });
          Object.assign(upd, a.set);
        }
        await doc.update(upd);
      }
      // 6. current Health / Resolve: re-clamped only when the new max is lower (spec 8.4); at a build (W3-3, D-1) set to max.
      //    A value an op of this run wrote explicitly (allowVitals) is left alone.
      phase = "clamp"; stage(phase);
      const clamp = {};
      const vitals = {};
      const written = new Set(exec.actor.flatMap((a) => a.paths));
      for (const k of ["health", "resolve"]) {
        const path = `system.derived.${k}.value`;
        const d = doc.system?.derived?.[k];
        const v = Number(getPath(srcOf(doc), path)), mx = Number(d?.max);
        if (!Number.isFinite(mx)) continue;
        if (p.build && !written.has(path)) { if (v !== mx) { clamp[path] = mx; vitals[k] = { from: Number.isFinite(v) ? v : null, to: mx }; } }
        else if (Number.isFinite(v) && v > mx) clamp[path] = mx;
      }
      if (Object.keys(clamp).length) {
        const before = Object.fromEntries(Object.keys(clamp).map((path) => [path, getPath(srcOf(doc), path) ?? null]));
        run.ops.push({ opId: p.build ? "_vitals" : "_clamp", kind: "actor", itemId: null, type: "actor", name: doc.name, paths: Object.keys(clamp), before, after: clamp });
        await doc.update(clamp);
      }
      // after-fingerprints (drift detection for undo), then the journal
      phase = "journal"; stage(phase);
      for (const e of run.ops) {
        if (e.kind === "actor") e.after = Object.fromEntries(e.paths.map((path) => [path, clone(getPath(srcOf(doc), path)) ?? null]));
        else if (e.kind !== "remove" && e.kind !== "order") { const it = doc.items.get(e.itemId); e.after = it ? fingerprint(srcOf(it)) : null; if (it) e.name = it.name; }
      }
      // the order entry keeps its sources only in memory (rollback); the journal needs the ids
      const stored = { ...run, ops: run.ops.map((e) => { if (e.kind !== "order") return e; const { before, ...rest } = e; return { ...rest, before: null }; }) };
      const { journal, dropped } = pruneJournal({ runs: [...readJournal(srcOf(doc)).runs, stored] }, D.now());
      await doc.update({ [JOURNAL_PATH]: journal });
      const warnings = [...p.warnings];
      if (!journal.runs.some((r) => r.runId === runId)) warnings.push(msg("undo.notStored", "The undo record could not be stored."));
      if (dropped.length) warnings.push(msg("undo.trimmed", `Older undo records were dropped to keep the actor small (${dropped.length}).`));
      const vText = Object.entries(vitals).map(([k, x]) => `${k === "health" ? "Health" : "Resolve"} ${x.from ?? "?"} -> ${x.to}`).join(", ");
      const keptMoved = reordered.filter((r) => !created.includes(r.itemId));
      const oText = keptMoved.length ? ` Talents in the proposal's order (${keptMoved.map((r) => `"${r.name}"${r.from && r.to && r.from !== r.to ? ` ${r.from} -> ${r.to}` : ""}`).join(", ")}; same ids).` : "";
      const message = `Applied to "${doc.name}": ${created.length} added, ${updated.length} changed, ${deleted.length} removed, ${p.fields.length} field(s).${vText ? ` New build: current ${vText} (max).` : ""}${oText}`;
      return { ...base, ok: true, runId, errors: [], warnings, created, updated: [...new Set(updated)], deleted, idMap, message, ...(vText ? { vitals } : {}), ...(reordered.length ? { reordered } : {}) };
    } catch (err) {
      D.log?.error?.(`moinens-ai-gen | writer apply failed at ${phase}`, err);
      const reason = String(err?.message ?? err).replace(/[\s.]+$/, "");
      try {
        await revert(doc, run.ops, { rollback: true, order: run.order, full: true, runId: run.runId });
        const e = msg("write.failed", `Writing failed at "${phase}" (${reason}); everything this run wrote was rolled back.`);
        return { ...base, errors: [e], rolledBack: true, message: e.message };
      } catch (rb) {
        D.log?.error?.("moinens-ai-gen | writer rollback failed", rb);
        try { const { journal } = pruneJournal({ runs: [...readJournal(srcOf(doc)).runs, { ...run, label: `${run.label} (partial)`.trim() }] }, D.now()); await doc.update({ [JOURNAL_PATH]: journal }); } catch { /* best effort: keep the partial run undoable */ }
        const e = msg("write.rollbackFailed", `Writing failed at "${phase}" (${reason}) and the rollback failed too (${String(rb?.message ?? rb)}); the partial run is in the undo list.`);
        return { ...base, errors: [e], rolledBack: false, runId, message: e.message };
      }
    }
  }

  async function execItemDoc(item, p, exec, run, base) {
    try {
      if (exec.world) {
        if (typeof D.createWorldItem !== "function") throw new Error("creating world items is not available");
        // stamped with the run id: undo deletes a world item only when it carries this stamp (worldItemOfRun)
        const data = { ...exec.world.data, flags: { ...(exec.world.data.flags ?? {}), [MODULE_ID]: { ...(exec.world.data.flags?.[MODULE_ID] ?? {}), [BUILT_RUN]: run.runId, [BUILT_FOR]: item.uuid } } };
        const created = await D.createWorldItem(data);
        run.ops.push({ opId: exec.world.opId, kind: "world", itemId: created.id, uuid: created.uuid, type: created.type, name: created.name, before: null, after: fingerprint(srcOf(created)) });
      } else if (exec.item?.paths.length) {
        run.ops.push({ opId: exec.item.opId, kind: "actor", itemId: null, type: item.type, name: item.name, paths: exec.item.paths, before: clone(exec.item.before), after: null });
        await item.update(exec.item.update);
        const e = run.ops[run.ops.length - 1];
        e.after = Object.fromEntries(e.paths.map((path) => [path, clone(getPath(srcOf(item), path)) ?? null]));
      } else return { ...base, ok: true, runId: null, errors: [], message: "Nothing to change." };
      const { journal } = pruneJournal({ runs: [...readJournal(srcOf(item)).runs, run] }, D.now());
      await item.update({ [JOURNAL_PATH]: journal });
      const w = run.ops[0];
      return { ...base, ok: true, runId: run.runId, errors: [], created: w.kind === "world" ? [w.itemId] : [], updated: w.kind === "actor" ? [String(srcOf(item)._id ?? item.id)] : [], idMap: w.kind === "world" ? { [w.opId]: w.uuid } : {}, message: w.kind === "world" ? `Created "${w.name}".` : `Updated "${item.name}".` };
    } catch (err) {
      try { await revert(item, run.ops, { rollback: true, runId: run.runId }); } catch (rb) { D.log?.error?.("moinens-ai-gen | writer rollback failed", rb); }
      const e = msg("write.failed", `Writing failed (${String(err?.message ?? err)}); rolled back.`);
      return { ...base, errors: [e], rolledBack: true, message: e.message };
    }
  }

  /* -------------------------------------------------------------- reverse writes (undo and rollback) */
  /** create items with their own ids (keepId); one retry for the ones still missing; throws naming what could not be created */
  async function createKeep(doc, data) {
    if (!data.length) return;
    const missing = () => data.filter((d) => !doc.items?.get?.(String(d._id)));
    try { await doc.createEmbeddedDocuments("Item", data, { keepId: true }); }
    catch (err) {
      const miss = missing();
      if (!miss.length) return;
      D.log?.warn?.("moinens-ai-gen | writer: re-creating items failed, one retry", err);
      await doc.createEmbeddedDocuments("Item", clone(miss), { keepId: true });
    }
    const still = missing();
    if (still.length) throw new Error(`could not re-create ${still.map((d) => `"${d.name}"`).join(", ")} with ${still.length > 1 ? "their" : "its"} id`);
  }
  /**
   * W5-A-2: re-create `pending` items (restored removals, old level documents; Map id -> source) and put the actor's items into
   * the run's pre-run `order` (restoreTarget: whole run = every item back in place; per item = only the pending ones), with ONE
   * delete and ONE create (movePlan: from the first out-of-order position on, keepId, current source). Without an `order`
   * (journal written before W5-A) the pending items are created at the end as before.
   */
  async function placeItems(doc, pending, order, full) {
    const has = (id) => !!doc.items?.get?.(id);
    if (!Array.isArray(order) || !order.length) { await createKeep(doc, [...pending.values()]); return; }
    const current = listOf(doc.items).map((i) => String(srcOf(i)._id ?? i.id));
    const { move } = movePlan(current, restoreTarget(current, order, [...pending.keys()], full));
    if (!move.length) return;
    const data = move.map((id) => pending.get(id) ?? clone(srcOf(doc.items.get(id))));
    const del = move.filter(has);
    if (del.length) await doc.deleteEmbeddedDocuments("Item", del);
    await createKeep(doc, data);
  }

  async function revert(doc, entries, { rollback = false, order = null, full = true, runId = null } = {}) {
    const isItem = docName(doc) === "Item";
    const o = undoOrder(entries);
    const skipped = [];
    const has = (id) => !!doc.items?.get?.(id);
    // actor fields (or the item document's own fields)
    for (const e of o.actor) {
      const upd = {};
      for (const path of e.paths) {
        if (!undoPathAllowed(path, "actor", isItem)) continue;   // security: never a field the writer does not write itself
        const b = e.before?.[path];
        if (b === null || b === undefined) {
          const now = getPath(srcOf(doc), path);
          if (typeof now === "string") upd[path] = "";
          else if (now !== undefined && /^system\.automations\.[^.]+$/.test(path)) { const [k, v] = dropKey(path); upd[k] = v; }
        } else upd[path] = clone(b);
      }
      if (Object.keys(upd).length) await doc.update(upd);
    }
    if (!isItem) {
      // removed items come back with their OLD ids (links from boosts/limits/powers stay intact); created at the end (placeItems)
      const pending = new Map();
      for (const e of o.restore) { if (has(e.itemId)) skipped.push(e); else pending.set(String(e.itemId), clone(e.before)); }
      // field updates written back path by path
      const rows = [];
      for (const e of o.reverse) {
        if (!has(e.itemId)) { skipped.push(e); continue; }
        const row = { _id: e.itemId };
        for (const path of e.paths ?? []) {
          if (!undoPathAllowed(path, "update")) continue;   // security: see undoPathAllowed
          const b = getPath(e.before, path);
          if (b === undefined) { const [k, v] = dropKey(path); row[k] = v; } else row[path] = clone(b);
        }
        rows.push(row);
      }
      if (rows.length) await doc.updateEmbeddedDocuments("Item", rows);
      // level swaps: the old level document back under the same id (created with the restored items)
      for (const e of o.swap) {
        if (has(e.itemId)) await doc.deleteEmbeddedDocuments("Item", [e.itemId]);
        pending.set(String(e.itemId), clone(e.before));
      }
      // rollback of a failed run: talents the order phase deleted and had not re-created yet (only items from before the run)
      if (rollback) for (const e of entries.filter((x) => x.kind === "order")) {
        for (const s of e.before ?? []) { const id = String(s?._id ?? ""); if (id && !has(id) && (order ?? []).includes(id)) pending.set(id, clone(s)); }
      }
      // adds deleted
      const del = o.remove.filter((e) => { if (!has(e.itemId)) { skipped.push(e); return false; } return true; }).map((e) => e.itemId);
      if (del.length) await doc.deleteEmbeddedDocuments("Item", del);
      // restored items created, everything back in the pre-run order (W5-A-2)
      await placeItems(doc, pending, order, full);
    }
    for (const e of entries.filter((x) => x.kind === "world")) {
      const d = typeof D.fromUuid === "function" ? await D.fromUuid(e.uuid) : null;
      if (worldItemOfRun(d, runId, doc?.uuid)) await d.delete(); else skipped.push(e);
    }
    if (rollback) return { skipped };
    return { skipped };
  }

  /* -------------------------------------------------------------- undo / status */
  function journalState(doc) {
    const src = srcOf(doc);
    const journal = readJournal(src);
    // security: a run carrying a path the writer never writes is forged (the journal is player-writable): not offered, not undone
    const onItemDoc = docName(doc) === "Item";
    journal.runs = journal.runs.filter((r) => undoRunTrusted(r, onItemDoc));
    const items = new Map(listOf(doc.items).map((i) => [String(srcOf(i)._id ?? i.id), srcOf(i)]));
    return { src, journal, items };
  }
  function undoStatus(doc) {
    if (!doc) return { available: false };
    const { src, journal, items } = journalState(doc);
    const now = D.now();
    const live = journal.runs.filter((r) => now - (Number(r.at) || 0) <= UNDO_TTL && r.ops.some((e) => !e.undone));
    const run = findRun({ runs: live });
    if (!run) {
      const expired = journal.runs.some((r) => r.ops.some((e) => !e.undone));
      return { available: false, ...(expired ? { expired: true } : {}), runs: [] };
    }
    const runs = live.map((r) => {
      const entries = r.ops.filter((e) => !e.undone);
      return describeRun(r, now, driftOf(entries, items, src));
    }).reverse();
    const drift = driftOf(run.ops.filter((e) => !e.undone), items, src, laterTouches(journal, run));
    return { available: true, runId: run.runId, at: run.at, age: now - (Number(run.at) || 0), drift, clean: !drift.length, changes: drift.length, runs };
  }
  async function undo(doc, runId = null, opts = {}) {
    const g = guard(doc);
    if (g) return g;
    return withLock(doc, () => undoLocked(doc, runId, opts));
  }
  async function undoLocked(doc, runId, { opIds = null, confirmDrift = false } = {}) {
    const { src, journal, items } = journalState(doc);
    const run = findRun(journal, runId);
    const none = (code, text) => ({ ok: false, errors: [msg(code, text)], message: text, runId: runId ?? null });
    if (!run) return none("undo.none", `Nothing to undo on "${doc.name}".`);
    if (D.now() - (Number(run.at) || 0) > UNDO_TTL) return none("undo.expired", `The undo record of "${doc.name}" is older than 24 hours.`);
    const entries = selectEntries(run, opIds);
    if (!entries.length) return none("undo.none", "Those changes are already undone.");
    const drift = driftOf(entries, items, src, laterTouches(journal, run));   // W6-R4: laterRun = changed by a later builder run
    for (const e of entries.filter((x) => x.kind === "world")) {
      const d0 = typeof D.fromUuid === "function" ? await D.fromUuid(e.uuid) : null;
      const d = worldItemOfRun(d0, run.runId, doc?.uuid) ? d0 : null;   // a uuid that is not this run's own world item counts as missing
      if (!d) drift.push({ opId: e.opId, itemId: e.itemId, name: e.name, why: "missing" });
      else if (e.after && fingerprint(srcOf(d)) !== e.after) drift.push({ opId: e.opId, itemId: e.itemId, name: d.name, why: "edited" });
    }
    if (drift.length && confirmDrift !== true) {
      const text = `"${doc.name}" changed after the builder wrote it (${drift.map((d) => `${d.name}: ${d.laterRun ? `${d.why} by a later builder run` : d.why}`).join(", ")}). Confirm to undo anyway.`;
      return { ok: false, needsConfirm: true, drift, errors: [msg("undo.drift", text)], message: text, runId: run.runId };
    }
    try {
      // whole run (or everything left of it) = every item back to its pre-run place; per item = only the restored ones
      const full = !opIds?.length || entries.length === run.ops.filter((e) => !e.undone).length;
      const { skipped } = await revert(doc, entries, { order: Array.isArray(run.order) ? run.order : null, full, runId: run.runId });
      const fresh = readJournal(srcOf(doc));
      const r = fresh.runs.find((x) => x.runId === run.runId);
      if (r) { const done = new Set(entries.map((e) => `${e.opId}:${e.itemId}:${e.kind}`)); for (const e of r.ops) if (done.has(`${e.opId}:${e.itemId}:${e.kind}`)) e.undone = true; }
      const { journal: pruned } = pruneJournal(fresh, D.now());
      await doc.update({ [JOURNAL_PATH]: pruned });
      const text = `Undone on "${doc.name}": ${entries.length - skipped.length} change(s)${skipped.length ? `, ${skipped.length} skipped (already gone or the id is taken)` : ""}.`;
      return { ok: true, runId: run.runId, errors: [], warnings: skipped.map((e) => msg("undo.skipped", `"${e.name}" was skipped`, { opId: e.opId, itemId: e.itemId })), undone: entries.map((e) => ({ opId: e.opId, itemId: e.itemId, kind: e.kind })), message: text };
    } catch (err) {
      D.log?.error?.("moinens-ai-gen | writer undo failed", err);
      const text = `Undo failed: ${String(err?.message ?? err)}`;
      return { ok: false, errors: [msg("undo.failed", text)], message: text, runId: run.runId };
    }
  }

  return { apply, undo, undoStatus };
}
