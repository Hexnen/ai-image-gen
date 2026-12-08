// Sketch agent (2026-12-08, fix after the real end-to-end run): the placeholders a painting put away. With the default
// "Remove (restorable)" the painting deletes the furniture and room-name drawings and keeps their data in the scene's sketch
// flag (sketch-flow.mjs storePlaceholders); the paint flow's layoutOf still reads them, so the NEXT painting uses them. The
// agent must see and edit the same sketch (else it "misses" the well and adds a second one).
//
// A stored placeholder has no document id: it gets a stable one from its content (Foundry-shaped, 16 letters and digits).
// An edit brings it back as a live document WITH THAT ID (the model's ref stays valid; the GM sees the changed placeholder
// over the painted map until the next painting puts it away again); a removal drops it from the flag. Snapshots of stored
// elements carry STORED_MARK, so the journal's undo puts them back away (re-created / restored data -> the flag again).
// PURE (dev/test-sketch-stored.mjs).
import { roomOf, objectOf } from "../sketch-layout.mjs";
import { fnv1a } from "../../anthropic/request.mjs";

/** Key on snapshot data of a stored element: undo puts it back into the painting's record, never onto the scene. */
export const STORED_MARK = "_sketchStored";

/** One flag entry ({documentName, data}) parsed as readLayout parses it. -> {kind: "room"|"object", o} | null */
export function parseStored(entry) {
  const data = entry?.data ?? {};
  const r = entry?.documentName === "Drawing" ? roomOf(data) : null;
  if (r) return { kind: "room", o: r };
  const o = objectOf(data, entry?.documentName);
  return o ? { kind: "object", o } : null;
}

const keyOf = (o, kind) => JSON.stringify([kind, o.source ?? "Drawing", o.label, o.shape, o.x, o.y, o.w, o.h, o.rotation ?? 0, o.points ?? null, o.layer ?? "", o.block ?? "", !!o.open]);
const idOf = (k) => `S${fnv1a(k)}${fnv1a(`~${k}`)}`.replace(/[^a-zA-Z0-9]/g, "0").slice(0, 16).padEnd(16, "0");

/**
 * A namer for stored elements, used in the order readLayout lists them (objects and rooms each in flag order). The same
 * content twice gets two ids (a counter in the key). -> (o, kind) => id
 */
export function storedNamer() {
  const seen = new Map();
  return (o, kind) => {
    if (o?.id) return o.id;
    const k = keyOf(o, kind), n = seen.get(k) ?? 0;
    seen.set(k, n + 1);
    return idOf(n ? `${k}#${n}` : k);
  };
}

/** Ids of the flag entries (aligned with `entries`; null for one readLayout skips). */
export function storedIds(entries) {
  const name = storedNamer();
  return (entries ?? []).map((e) => { const p = parseStored(e); return p ? name(p.o, p.kind) : null; });
}

const plainObj = (v) => v && typeof v === "object" && !Array.isArray(v);
/** A document update (dotted keys allowed) folded into plain data, as Foundry merges it (objects deep, arrays replaced). */
export function mergeChange(data, change) {
  const out = structuredClone(data ?? {});
  const put = (target, key, v) => {
    const ks = key.split(".");
    let x = target;
    for (const k of ks.slice(0, -1)) x = plainObj(x[k]) ? x[k] : (x[k] = {});
    const last = ks.at(-1);
    if (plainObj(v) && plainObj(x[last])) for (const [k2, v2] of Object.entries(v)) put(x[last], k2, v2);
    else x[last] = structuredClone(v);
  };
  for (const [k, v] of Object.entries(change ?? {})) if (k !== "_id") put(out, k, v);
  return out;
}

/**
 * The tools' scene adapter (tools.mjs header) with the stored placeholders as editable elements.
 * @param {object} base  the adapter of the live documents
 * @param {{entries:()=>Promise<{documentName:string, data:object}[]>, save:(entries)=>Promise}} store  the painting's record
 */
export function withStored(base, { entries, save }) {
  const read = async () => { const list = [...((await entries()) ?? [])]; return { list, ids: storedIds(list) }; };
  const clean = (d) => { const { _id, [STORED_MARK]: _m, ...data } = d; void _id; void _m; return data; };
  /** Put marked snapshot data back into the record (undo of a removal or of an edit). */
  const putBack = async (cls, data) => {
    const { list } = await read();
    for (const d of data) list.push({ documentName: cls, data: clean(d) });
    await save(list);
  };
  return {
    ...base,
    create: async (cls, data, o = {}) => {
      const back = (data ?? []).filter((d) => d?.[STORED_MARK]), rest = (data ?? []).filter((d) => !d?.[STORED_MARK]);
      if (back.length) await putBack(cls, back);
      return rest.length ? base.create(cls, rest, o) : [];
    },
    update: async (cls, changes) => {
      const { list, ids } = await read();
      const live = [], out = [], back = [];
      for (const ch of changes ?? []) {
        if (ch?.[STORED_MARK]) { back.push(ch); continue; }
        const k = ids.indexOf(ch?._id);
        if (k >= 0 && list[k]?.documentName === cls) out.push({ k, data: { ...mergeChange(list[k].data, ch), _id: ch._id } });
        else live.push(ch);
      }
      if (live.length) await base.update(cls, live);
      if (out.length) {
        // out of the record first (the same id must never be both stored and live), then on the scene with its id
        const gone = new Set(out.map((x) => x.k));
        await save(list.filter((_, i) => !gone.has(i)));
        await base.create(cls, out.map((x) => x.data), { keepId: true });
      }
      if (back.length) {
        await base.remove(cls, back.map((d) => d._id), { missingOk: true });
        await putBack(cls, back);
      }
    },
    remove: async (cls, ids, o = {}) => {
      const { list, ids: sIds } = await read();
      const drop = new Set((ids ?? []).map((id) => sIds.indexOf(id)).filter((k) => k >= 0 && list[k]?.documentName === cls));
      if (drop.size) await save(list.filter((_, i) => !drop.has(i)));
      const rest = (ids ?? []).filter((id) => !drop.has(sIds.indexOf(id)));
      if (rest.length) await base.remove(cls, rest, o);
    },
    snapshot: async (cls, ids) => {
      const { list, ids: sIds } = await read();
      const stored = [], rest = [];
      for (const id of ids ?? []) {
        const k = sIds.indexOf(id);
        if (k >= 0 && list[k]?.documentName === cls) stored.push({ ...structuredClone(list[k].data), _id: id, [STORED_MARK]: true });
        else rest.push(id);
      }
      return [...stored, ...(rest.length ? await base.snapshot(cls, rest) : [])];
    }
  };
}
