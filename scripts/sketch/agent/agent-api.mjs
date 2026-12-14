// Sketch agent (2026-12-08): Foundry wiring. One harness (scripts/build/harness.mjs, the character builder's loop: caps,
// cost cap per message, module limits, call log, prompt cache, append-only history in IndexedDB) with the sketch pack
// (pack.mjs) instead of a system pack; one session per scene. GM only; loaded on demand (api.sketch.agent, the window).
// The model, effort and nothing else are its own settings (build-settings.mjs readSketchAgentSettings); the caps, the
// cache lifetime and the spending limits are the builder's.
//
// Live checks: sketchAgentTestHooks.fetchImpl = a scripted fake model (Messages SSE). While it is set the harness sends
// to it with a placeholder key: never a paid call, the real key is never read. The dev dry relay (dry-transport.mjs, lane
// pages only) works too.
import { MODULE_ID } from "../../constants.mjs";
import { getKey } from "../../settings.mjs";
import { reserveBudget, recordCost } from "../../limits.mjs";
import { logCall } from "../../call-log.mjs";
import { redact } from "../../redact.mjs";
import { createHarness, transcriptOf } from "../../build/harness.mjs";
import { createSessionStore } from "../../build/session-store.mjs";
import { readSketchAgentSettings } from "../../build/build-settings.mjs";
import { t as tHarness } from "../../build/harness-lang.mjs";
import { dryWiring } from "../../build/dry-transport.mjs";
import { layoutOf, renderSchematic, sketchState } from "../sketch-flow.mjs";
import { sceneFrame, SKETCH_FLAG, VIEW_FLAG } from "../sketch-layout.mjs";
import { mapLevelOf } from "../../scene/scene-mode.mjs";
import { withStored } from "./stored.mjs";
import { createSketchPack } from "./pack.mjs";
import { createJournal } from "./journal.mjs";
import { VIEW_EDGE, VIEW_MIN_LABEL_PX } from "./tools.mjs";
import { toSquares, checkSketch } from "./check.mjs";

/** Live checks only (see the header). */
export const sketchAgentTestHooks = { fetchImpl: null };
const TEST_KEY = "test-placeholder-not-a-key";

const U = () => import("../../upscale/upscale-flow.mjs");
export const keyOf = (scene) => scene?.uuid ?? "";

// ---------- the scene adapter (tools.mjs header) ----------

/** Base64 of a Blob. */
async function base64Of(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * The picture the agent looks at: the painter's schematic of the scene (no padding) with square numbers on a margin and
 * the check's problems circled in red and numbered. -> {blob, width, height, mediaType}
 */
export async function agentView(scene, { marks = [], edge = VIEW_EDGE } = {}) {
  const { rect, grid } = sceneFrame(scene);
  const M = 26;
  const k = (edge - M - 6) / Math.max(rect.w, rect.h);
  const W = Math.max(16, Math.round(rect.w * k)), H = Math.max(16, Math.round(rect.h * k));
  // the agent reads the words at ~1,000 px: never below VIEW_MIN_LABEL_PX (they wrap / avoid each other as the painter's do); open passages (gaps) dotted grey
  const sch = await renderSchematic(scene, { width: W, height: H, minLabelPx: VIEW_MIN_LABEL_PX, labelScale: 1.15, gaps: true, secrets: true, grid: true });
  const bmp = await createImageBitmap(sch.blob);
  const c = new OffscreenCanvas(W + M + 6, H + M + 6), ctx = c.getContext("2d");
  ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, M, M); bmp.close?.();
  const sq = sch.square, f = sch.frame;
  const X = (x) => M + f.ox + x * sq, Y = (y) => M + f.oy + y * sq;
  const cols = rect.w / grid.size, rows = rect.h / grid.size;
  const step = sq >= 28 ? 1 : sq >= 14 ? 2 : 5;
  ctx.fillStyle = "#333"; ctx.font = `${Math.max(9, Math.min(13, Math.round(sq * 0.45)))}px Arial, sans-serif`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (let i = 0; i <= cols + 1e-6; i += step) ctx.fillText(String(i), X(i), M / 2);
  ctx.textAlign = "right";
  for (let j = 0; j <= rows + 1e-6; j += step) ctx.fillText(String(j), M - 4, Y(j));
  ctx.textAlign = "center";
  marks.forEach((m, i) => {
    if (!m?.at) return;
    const x = X(m.at[0]), y = Y(m.at[1]), r = Math.max(8, sq * 0.45);
    ctx.strokeStyle = m.level === "error" ? "#e00000" : "#ff6a00"; ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = ctx.strokeStyle; ctx.font = "bold 12px Arial, sans-serif"; ctx.fillText(String(i + 1), x + r + 6, y - r);
  });
  const blob = await c.convertToBlob({ type: "image/png" });
  return { blob, width: c.width, height: c.height, mediaType: "image/png" };
}

/** The tools' scene adapter for a real Scene (target level = the viewed one, as the paint flow uses); the placeholders a
 *  painting put away are editable too (stored.mjs). */
export function sceneAdapter(scene) {
  return withStored(liveAdapter(scene), {
    entries: async () => sketchState(scene)?.removed ?? [],
    save: async (list) => { if (sketchState(scene)) await scene.update({ [`flags.${MODULE_ID}.${SKETCH_FLAG}.removed`]: list }); }
  });
}

function liveAdapter(scene) {
  const levelId = async () => (await U()).targetFor(scene, { levelId: mapLevelOf(scene)?.id }).levelId;
  const withLevel = async (data) => {
    const lv = await levelId();
    return lv && (scene.levels?.size ?? 0) > 1 ? data.map((d) => (d.levels ? d : { ...d, levels: [lv] })) : data;
  };
  return {
    layout: async () => layoutOf(scene),
    create: async (cls, data, { keepId = false } = {}) => {
      if (!data?.length) return [];
      const docs = await scene.createEmbeddedDocuments(cls, keepId ? data : await withLevel(data), keepId ? { keepId: true } : {});
      return docs.map((d) => d.id);
    },
    update: async (cls, changes) => { if (changes?.length) await scene.updateEmbeddedDocuments(cls, changes); },
    remove: async (cls, ids) => {
      const live = (ids ?? []).filter((id) => scene.getEmbeddedDocument(cls, id));
      if (live.length) await scene.deleteEmbeddedDocuments(cls, live);
    },
    snapshot: async (cls, ids) => (ids ?? []).map((id) => scene.getEmbeddedDocument(cls, id)?.toObject?.()).filter(Boolean),
    // the paint view (set_paint_mode): the scene flag the paint window and the next painting read (sketch-layout.mjs VIEW_FLAG)
    setView: async (v) => { await scene.update({ [`flags.${MODULE_ID}.${VIEW_FLAG}`]: v }); },
    render: async ({ marks = [] } = {}) => {
      const v = await agentView(scene, { marks });
      return { data: await base64Of(v.blob), mediaType: v.mediaType, width: v.width, height: v.height };
    },
    resize: async (w, h) => {
      const Uf = await U();
      if (Uf.sourceOf(Uf.targetFor(scene, { levelId: mapLevelOf(scene)?.id }))) return { ok: false, reason: "the scene has a map picture; ask the GM to change its size in the scene settings" };
      const size = sceneFrame(scene).grid.size;
      await scene.update({ width: w * size, height: h * size });
      return { ok: true };
    }
  };
}

// ---------- the harness ----------

let agent = null;

/** The agent (harness + journal), built on first use. GM only. */
export function getSketchAgent({ game = globalThis.game } = {}) {
  if (!game?.user?.isGM) return null;
  if (agent) return agent;
  const journal = createJournal();
  const adapters = new Map();
  const adapterFor = (scene) => { const k = keyOf(scene); if (!adapters.has(k)) adapters.set(k, sceneAdapter(scene)); return adapters.get(k); };
  const pack = createSketchPack({ adapterFor, journal, keyOf });
  const store = createSessionStore({
    indexedDB: (() => { try { return globalThis.indexedDB ?? null; } catch { return null; } })(),
    onWarn: (e) => console.warn(`${MODULE_ID} | sketch agent conversations kept in memory only (IndexedDB unavailable)`, e)
  });
  const dry = dryWiring({ game });
  const fake = () => typeof sketchAgentTestHooks.fetchImpl === "function";
  const harness = createHarness({
    getPack: () => pack,
    getApiKey: () => (fake() ? TEST_KEY : dry ? dry.apiKey : getKey("anthropic")),
    settings: () => (dry ? dry.settings(readSketchAgentSettings(game)) : readSketchAgentSettings(game)),
    limits: { reserve: (usd) => reserveBudget(usd, { perRequest: usd }), record: (usd) => (fake() ? Promise.resolve() : recordCost(usd)) },
    log: (entry) => (fake() ? Promise.resolve() : logCall({ ...(dry ? dry.log(entry) : entry), caller: "sketch-agent" })),
    fetchImpl: (...a) => (fake() ? sketchAgentTestHooks.fetchImpl(...a) : dry ? dry.fetchImpl(...a) : globalThis.fetch(...a)),
    ...(dry ? { transport: dry.transport } : {}),
    store,
    worldId: () => game.world?.id ?? "world",
    redact: (s) => redact(s),
    t: (key, data) => tHarness(key, data, game)
  });
  agent = {
    harness, journal, pack, adapterFor,
    openSession: (scene) => harness.openSession(scene),
    getSession: (scene) => harness.getSession(scene),
    settings: () => harness.settings(),
    transcriptOf,
    /** The check of a scene's sketch (free, local). */
    check: async (scene) => checkSketch(toSquares(await adapterFor(scene).layout())),
    /** Undo the agent's last message on a scene. */
    undo: (scene) => journal.undo(keyOf(scene), adapterFor(scene)),
    canUndo: (scene) => journal.canUndo(keyOf(scene)),
    testHooks: sketchAgentTestHooks
  };
  return agent;
}
