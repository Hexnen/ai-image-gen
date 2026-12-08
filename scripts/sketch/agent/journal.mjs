// Sketch agent (2026-12-08): undo of the agent's changes, per scene, one step = one GM message (the window opens a step
// before sending and closes it after). PURE: it works through the same adapter as the tools (tools.mjs header). Kept in
// memory for the page's lifetime (a reload forgets it; the scene itself keeps every change).
//
// Recorded: created ids, removed documents' full data (re-created with keepId, so later steps' refs stay valid), updated
// documents' data before the change. Undo plays a step backwards.

export const MAX_STEPS = 20;

export function createJournal({ max = MAX_STEPS } = {}) {
  const stacks = new Map();   // key -> [{label, at, ops:[]}]
  const open = new Map();     // key -> step being recorded
  const stackOf = (key) => stacks.get(key) ?? stacks.set(key, []).get(key);

  function begin(key, label = "") {
    end(key);
    const step = { label: String(label).slice(0, 80), at: Date.now(), ops: [] };
    open.set(key, step);
    return step;
  }
  function end(key) {
    const step = open.get(key);
    open.delete(key);
    if (!step?.ops.length) return null;
    const st = stackOf(key);
    st.push(step);
    if (st.length > max) st.splice(0, st.length - max);
    return step;
  }
  /** A recorder bound to a scene key (what the tools get as `journal`). Outside a step each call is its own step. */
  function recorder(key) {
    const rec = (op) => {
      const step = open.get(key);
      if (step) step.ops.push(op);
      else { begin(key, "api"); open.get(key).ops.push(op); end(key); }
    };
    return {
      created: (cls, ids) => { if (ids?.length) rec({ t: "created", cls, ids: [...ids] }); },
      removed: (cls, data) => { if (data?.length) rec({ t: "removed", cls, data: JSON.parse(JSON.stringify(data)) }); },
      updated: (cls, before) => { if (before?.length) rec({ t: "updated", cls, data: JSON.parse(JSON.stringify(before)) }); }
    };
  }
  const canUndo = (key) => (stacks.get(key)?.length ?? 0) > 0 && !open.has(key);
  const steps = (key) => (stacks.get(key) ?? []).map((s) => ({ label: s.label, at: s.at, ops: s.ops.length }));

  /** Undo the last finished step of `key` through `adapter`. -> {ok, undone: n} */
  async function undo(key, adapter) {
    if (open.has(key)) return { ok: false, reason: "busy" };
    const st = stacks.get(key);
    const step = st?.pop();
    if (!step) return { ok: false, reason: "empty" };
    let n = 0;
    for (const op of [...step.ops].reverse()) {
      if (op.t === "created") { await adapter.remove(op.cls, op.ids, { missingOk: true }); n += op.ids.length; }
      else if (op.t === "removed") { await adapter.create(op.cls, op.data, { keepId: true }); n += op.data.length; }
      else if (op.t === "updated") { await adapter.update(op.cls, op.data); n += op.data.length; }
    }
    return { ok: true, undone: n, label: step.label };
  }
  return { begin, end, recorder, canUndo, undo, steps, isOpen: (key) => open.has(key) };
}
