// Fake scene + the sketch tools' adapter (scripts/sketch/agent/tools.mjs header) for node tests: plain arrays of walls,
// lights, drawings and tiles, read through the real readLayout. No Foundry, no network. Used by test-sketch-agent.mjs and
// test-sketch-v2.mjs (one copy: no duplicated helpers).
import * as Ly from "../../scripts/sketch/sketch-layout.mjs";

let idSeq = 0;
const newId = () => `id${String(++idSeq).padStart(4, "0")}abcdefghij`.slice(0, 16);
const COLL = { Wall: "walls", AmbientLight: "lights", Drawing: "drawings", Tile: "tiles" };
const setPath = (o, path, v) => { const ks = path.split("."); let x = o; for (const k of ks.slice(0, -1)) x = (x[k] ??= {}); x[ks.at(-1)] = v; };
const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
/** Foundry's update merge: a nested object merges into what the document has (flags are never replaced wholesale). */
const mergeInto = (doc, k, v) => { if (isObj(v) && isObj(doc[k])) for (const [k2, v2] of Object.entries(v)) mergeInto(doc[k], k2, v2); else doc[k] = structuredClone(v); };

// a PNG header claiming 640 x 448 (enough for pngSize; the fake model never decodes it)
export const TINY_PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]), Buffer.from([0, 0, 2, 128, 0, 0, 1, 192, 8, 6, 0, 0, 0])]).toString("base64");

/** A scene w x h squares (size px per square, pad px of padding) and its adapter. */
export function fakeScene({ w = 20, h = 14, size = 100, pad = 100, distance = 5, units = "ft" } = {}) {
  const scene = {
    uuid: `Scene.fake${++idSeq}`, name: "Karczma",
    dimensions: { sceneX: pad, sceneY: pad, sceneWidth: w * size, sceneHeight: h * size, size, distance },
    grid: { size, distance, units, type: 1 },
    walls: [], lights: [], drawings: [], tiles: []
  };
  const adapter = {
    layout: async () => Ly.readLayout(scene),
    create: async (cls, data, { keepId = false } = {}) => data.map((d) => { const doc = { ...structuredClone(d), _id: keepId && d._id ? d._id : newId() }; scene[COLL[cls]].push(doc); return doc._id; }),
    update: async (cls, changes) => {
      for (const ch of changes) {
        const doc = scene[COLL[cls]].find((x) => x._id === ch._id);
        if (!doc) continue;
        for (const [k, v] of Object.entries(ch)) if (k !== "_id") { if (k.includes(".")) setPath(doc, k, structuredClone(v)); else mergeInto(doc, k, v); }
      }
    },
    remove: async (cls, ids) => { scene[COLL[cls]] = scene[COLL[cls]].filter((x) => !ids.includes(x._id)); },
    snapshot: async (cls, ids) => scene[COLL[cls]].filter((x) => ids.includes(x._id)).map((x) => structuredClone(x)),
    render: async () => ({ data: TINY_PNG, mediaType: "image/png", width: 640, height: 448 }),
    setView: async (v) => { setPath(scene, `flags.moinens-ai-gen.${Ly.VIEW_FLAG}`, structuredClone(v)); },
    resize: async (W, Hh) => { scene.dimensions.sceneWidth = W * size; scene.dimensions.sceneHeight = Hh * size; return { ok: true }; }
  };
  return { scene, adapter };
}
