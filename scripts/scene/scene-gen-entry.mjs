// 2026-12-09 "Generuj scenę" through the Batch API: the batch handler (results arrive at any later start, on whichever GM page
// the batch machinery picks, so it is registered at every start) and its batches-window entry. Everything heavy on demand.
import { registerBatchApply } from "../batch/external.mjs";
import { SCENE_GEN_APPLY_ID } from "../constants.mjs";

/** ready (GM): register the handler (scene-gen.mjs applySceneGenBatchItem). */
export function registerSceneGen() {
  if (!game.user?.isGM) return;
  const flow = () => import("./scene-gen.mjs");
  try {
    registerBatchApply(SCENE_GEN_APPLY_ID, (a) => flow().then((m) => m.applySceneGenBatchItem(a)), {
      describe: (item) => ({ name: item?.meta?.payload?.name ?? item?.meta?.name ?? "?", kind: game.i18n.localize(item?.meta?.payload?.sceneUuid ? "AIIMG.Theatre.Kind" : "AIIMG.SceneMap.Generate") }),
      open: ({ item }) => flow().then((m) => m.openGenerated(item?.meta?.payload)),
      openLabel: game.i18n.localize("AIIMG.SceneMap.GenOpen")
    });
  } catch (e) { console.error("moinens-ai-gen | scene generation batch handler", e); }
}
