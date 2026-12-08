// Sketch agent (2026-12-08): the "pack" the builder harness (scripts/build/harness.mjs) drives, like a system pack drives
// the character builder: staticPrompt (own rules, scripts/sketch/agent/prompt.mjs), tools (tools.mjs), runTool, and
// snapshot = the sketch block that opens every GM message (one line per element, keyed by document id, so the harness's
// generic sheet-sync sends only what changed: the GM's hand edits included). PURE: the scene comes in through adapterFor.
import { toolDefs, runSketchTool, TOOLS_VERSION } from "./tools.mjs";
import { toSquares, elementLines, sceneHeader, extraLines } from "./check.mjs";
import { SKETCH_RULES, SKETCH_GUIDE, SKETCH_RULES_VERSION, turnNote } from "./prompt.mjs";
import { estimateTokens, fnv1a } from "../../anthropic/index.mjs";
import { serial } from "../../sync/doc-write.mjs";

export const PACK_ID = "sketch-agent";
export const PACK_VERSION = TOOLS_VERSION * 100 + SKETCH_RULES_VERSION;

/** The sketch block of a layout: header line + one line per element + the extra lines (check.mjs extraLines). -> {text, fingerprint, lines: Map, tokensEst} */
export function sketchSnapshot(layout, docUuid = "") {
  const m = toSquares(layout);
  const els = elementLines(m);
  const head = `scene ${sceneHeader(m)}${els.length ? "" : "; the sketch is empty"}`;
  // the paint mode, own heights, terrain and named wall runs too (what read_sketch adds): the GM's hand edits reach the model
  const lines = new Map([["scene", head], ...els, ...(els.length ? extraLines(m) : [])]);
  const text = [`<sheet doc="${String(docUuid).replace(/["<>]/g, "")}" kind="sketch">`, ...lines.values(), "</sheet>"].join("\n");
  return { text, fingerprint: fnv1a(text), lines, tokensEst: estimateTokens(text) };
}

/**
 * @param {{adapterFor:(scene)=>object, journal?:object, keyOf?:(scene)=>string}} o
 *   adapterFor: the scene adapter (tools.mjs header); journal: journal.mjs (undo), keyed by keyOf(scene) (default its uuid)
 */
export function createSketchPack({ adapterFor, journal = null, keyOf = (s) => s?.uuid ?? "" } = {}) {
  const defs = toolDefs();
  // the harness runs one step's tool calls in parallel; on one scene they must run one after another, in the order the
  // model wrote them (each reads the layout the previous one left: two add_room calls share their wall, never double it)
  const queues = new Map();
  const queueOf = (doc) => { const k = keyOf(doc); if (!queues.has(k)) queues.set(k, serial()); return queues.get(k); };
  return {
    id: PACK_ID, version: PACK_VERSION, label: "Sketch agent",
    staticPrompt: async () => ({ rules: SKETCH_RULES, rulesDigest: SKETCH_GUIDE, catalogIndex: "", fingerprint: `${PACK_ID}-${PACK_VERSION}` }),
    tools: () => defs,
    // the answer's language and form, restated at the end of every GM message (harness.mjs turnNoteBlock)
    turnNote,
    runTool: (name, input, { doc } = {}) => queueOf(doc)(() => runSketchTool(name, input, { adapter: adapterFor(doc), journal: journal?.recorder?.(keyOf(doc)) ?? null })),
    snapshot: async (doc) => sketchSnapshot(await adapterFor(doc).layout(), doc?.uuid ?? "")
  };
}
