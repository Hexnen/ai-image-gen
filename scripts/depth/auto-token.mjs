// 2026-12-06 (owner: "uruchom też to co na później"): a token picture made by Fast or Batch (generate dialog, its preview /
// pick window, a batch result applied by itself or picked) gets its depth map by itself, so the token parallax has it at
// once. Rules (pure part: depth-settings.mjs autoTokenDepthDecision; provisional choices in dev/auto-token-depth.md):
//   - world setting `autoTokenDepth` (on by default) turns it off everywhere
//   - depth must be on for the actor's type (depthOnFor: the Depth tab, or the Pipeline tab's Depth step)
//   - only the FREE engine (browser) runs by itself; with Runware or the image model configured nothing runs (no question)
//   - never a model download here (noDownload): a browser without the model gets one warning per page load
//   - the pipeline's own token (a crop with the cropped portrait map) and pictures shared with the portrait are left alone
// One map at a time (the browser engine holds one model); the free run is in the call log like every free depth run.
import { MODULE_ID } from "../constants.mjs";
import { settingGet } from "../sync/settings.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { autoTokenDepthDecision } from "../depth-settings.mjs";
import { depthIndex } from "./depth-index.mjs";
import { fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

export const AUTO_TOKEN_DEPTH = "autoTokenDepth";
/** applyTargets sources that make a token picture by Fast or Batch ("pipeline", "background", "undo", "restore" are not). */
export const AUTO_DEPTH_SOURCES = Object.freeze(["fast", "pick", "batch"]);

let queue = Promise.resolve();
let warnedDownload = false;

/**
 * After applyTargets: queue the token's depth map when the rules allow. `applied` = applyTargets' result, `path` = the
 * picture (the unframed one when Tokenizer framed the token: the token parallax reads that picture's map).
 * @returns {Promise<{made:boolean, why?:string}>|null} null = not a token apply of Fast / Batch
 */
export function autoTokenDepth(applied, path, source) {
  if (!game.user?.isGM || !AUTO_DEPTH_SOURCES.includes(source) || !path) return null;
  const list = applied ?? [];
  const tok = list.find((a) => a?.slot === "token");
  // a picture applied to the portrait too: the token shows the portrait, whose depth is the portrait's business (pipeline)
  if (!tok || list.some((a) => a?.slot === "portrait")) return null;
  const job = queue.then(() => makeTokenDepth(tok, path)).catch((e) => {
    console.warn(`${MODULE_ID} | automatic token depth`, e);
    return { made: false, why: "error" };
  });
  queue = job;
  return job;
}

async function makeTokenDepth(tok, path) {
  const doc = await fromUuid(tok.uuid).catch(() => null);
  const actor = doc?.documentName === "Actor" ? doc : doc?.actor ?? null;
  const key = actor ? resolveTypeKey(actor) : "";
  if (!key) return { made: false, why: "noType" };
  const cfg = getConfig(key);
  const map = await depthIndex.lookup(path).catch(() => null);
  const d = autoTokenDepthDecision({ setting: settingGet(AUTO_TOKEN_DEPTH, true) !== false, cfg, hasMap: !!map?.depth });
  if (!d.run) {
    if (d.why === "paid") console.info(`${MODULE_ID} | automatic token depth skipped for ${actor.name}: the type's depth engine (${cfg.depth.engine}) is paid; paid engines never run by themselves`);
    return { made: false, why: d.why };
  }
  const { runDepthAsked } = await import("./entry.mjs");
  try {
    // engine "browser" again on purpose: whatever happens to the settings meanwhile, this path never makes a paid call
    await runDepthAsked({
      path, typeKey: key, engine: "browser", noDownload: true,
      subject: { uuid: actor.uuid, name: actor.name, target: "token", caller: AUTO_TOKEN_DEPTH }
    });
  } catch (e) {
    if (e?.code === "needsDownload") {
      if (!warnedDownload) ui.notifications?.warn(L("AIIMG.AutoDepth.NeedsDownload"));
      warnedDownload = true;
      return { made: false, why: "needsDownload" };
    }
    if (e?.cancelled) return { made: false, why: "cancelled" };
    ui.notifications?.warn(F("AIIMG.AutoDepth.Failed", { name: actor.name ?? "", why: String(e?.message ?? e) }));
    return { made: false, why: "error" };
  }
  import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks?.()).catch(() => {});
  console.info(`${MODULE_ID} | automatic token depth saved for ${actor.name} (${path})`);
  return { made: true };
}
