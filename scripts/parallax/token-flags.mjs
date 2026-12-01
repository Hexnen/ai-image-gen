// Token parallax: the switches stored in flags (C7, 2026-11-30: split out of token-parallax.mjs, which re-exports FLAG /
// FLAG_GM_ON). The token's own mode, the scene's GM-only list of confirmed "on" tokens and the GM's mirror of it (one
// queued write per scene; the future S5 seam).
import { MODULE_ID } from "../constants.mjs";
import { gmOnList, gmOnListAfterAll, gmOnToReapply, TOKEN_MODES } from "./token-core.mjs";
import { serial, timedWrite } from "../sync/doc-write.mjs";

export const FLAG = "tokenParallax";
/** W6-U: scene flag, ids of tokens whose "on" a GM confirmed (scenes are GM-only: an owner cannot forge it). */
export const FLAG_GM_ON = "tokenParallaxGmOn";

/** Token override, tolerant: "" / "on" / "off" (also an object {v} written by other tools). */
export function tokenMode(doc) {
  let m = doc?.getFlag?.(MODULE_ID, FLAG) ?? "";
  if (m && typeof m === "object") m = m.v ?? "";
  return TOKEN_MODES.includes(m) ? m : "";
}

/** W6-U: did a GM confirm this token's "on"? (its id in the scene's GM-only list) */
export function gmOn(doc) {
  const id = doc?.id;
  return !!id && gmOnList(doc?.parent?.getFlag?.(MODULE_ID, FLAG_GM_ON)).includes(id);
}

/** W6-U (GM, own action): keep the scene's GM list in step with the mode the GM gave a token.
    Bughunt r3: Foundry fires createToken / updateToken once per document of a batch in the same tick, and setFlag replaces
    the whole list, so per-token writes overwrote each other. The modes are collected per scene and written in one update,
    through a per-scene chain that reads the list only after the previous write has landed. */
const gmOnQueues = new Map();   // scene uuid -> { pending: Map(tokenId -> mode), recent: Map(tokenId -> {mode, at}), run (serial queue) }
export function mirrorGmOn(doc, mode) {
  const scene = doc?.parent;
  if (!game.user?.isGM || !scene || scene.documentName !== "Scene" || !doc.id) return Promise.resolve();
  let q = gmOnQueues.get(scene.uuid);
  if (!q) gmOnQueues.set(scene.uuid, (q = { pending: new Map(), recent: new Map(), run: serial() }));
  q.pending.set(doc.id, mode);
  q.recent.set(doc.id, { mode, at: Date.now() });
  return q.run(async () => {
    if (!q.pending.size) return;   // an earlier call of the same batch wrote this one too
    const changes = [...q.pending];
    q.pending.clear();
    const next = gmOnListAfterAll(scene.getFlag(MODULE_ID, FLAG_GM_ON), changes);
    if (next) await timedWrite(scene.setFlag(MODULE_ID, FLAG_GM_ON, next));   // P20 D113 (F18)
  });
}

/** Bughunt r4: the scene's GM list changed (any client, also this one): another GM client's write may have dropped a mode
    this client wrote moments ago (each writes its whole array). Re-apply those, if their token still has that mode. */
const GM_ON_RECENT_MS = 10000;
export function reconcileGmOn(scene) {
  const q = game.user?.isGM ? gmOnQueues.get(scene?.uuid) : null;
  if (!q?.recent.size) return;
  const now = Date.now();
  for (const [id, r] of q.recent) if (now - r.at > GM_ON_RECENT_MS) q.recent.delete(id);
  const redo = gmOnToReapply(scene.getFlag(MODULE_ID, FLAG_GM_ON), q.recent, {
    now, ttl: GM_ON_RECENT_MS, modeOf: (id) => { const d = scene.tokens?.get(id); return d ? tokenMode(d) : undefined; }
  });
  for (const [id, mode] of redo) {
    const d = scene.tokens.get(id);
    if (d) mirrorGmOn(d, mode).catch((e) => console.warn(`${MODULE_ID} | token parallax`, e));
  }
}
