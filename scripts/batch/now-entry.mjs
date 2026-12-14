// The batch handlers of paid "Now" pictures that waited on disk (now-hold.mjs): what "Use" in Pracownia does with one after
// its window is gone. Registered at every start (GM); everything heavy is loaded on use. Scene generation and the sketch
// painting use their own batch handlers; document pictures and AI Tiles need none.
import { registerBatchApply } from "./external.mjs";
import { getBatch } from "./record.mjs";
import { NOW_APPLY_ID, CUTOUT_APPLY_ID, CHARREF_APPLY_ID } from "../constants.mjs";

const L = (k) => game.i18n.localize(k);
const F = (k, d) => game.i18n.format(k, d);

const openFile = ({ batch, item }) => {
  const rec = getBatch(batch?.id) ?? batch;
  const path = rec?.candidates?.find((c) => c.id === item?.id)?.path ?? rec?.candidates?.[0]?.path;
  if (path) new foundry.applications.apps.ImagePopout({ src: path, window: { title: item?.meta?.name ?? "" } }).render({ force: true });
};

/** No module step knows this picture any more: the file is copied out (applyPickedExternal) and the GM told where it is. */
function byHand({ path }) {
  ui.notifications.info(F("AIIMG.Hold.Saved", { path: foundry.utils.escapeHTML(String(path)) }), { permanent: true });
  return { path };
}

export function registerNowPicks() {
  if (!game.user?.isGM) return;
  const actorCard = (kindKey) => ({
    describe: (item) => ({ name: item?.meta?.name ?? "?", kind: L(kindKey) })
  });
  try {
    registerBatchApply(NOW_APPLY_ID, byHand, {
      describe: (item) => ({ name: item?.meta?.name ?? "?", kind: L("AIIMG.Hold.ByHand") }),
      context: (item) => ({ subject: item?.meta?.name ?? "", use: F("AIIMG.Hold.ByHandUse", { folder: item?.meta?.saveTo?.dir ?? "" }), pictures: [] }),
      open: openFile, openLabel: L("AIIMG.Hold.OpenPicture")
    });
    registerBatchApply(CUTOUT_APPLY_ID, (a) => import("../cutout/cutout-flow.mjs").then((m) => m.applyCutoutPick(a)), actorCard("AIIMG.Hold.Cutout"));
    registerBatchApply(CHARREF_APPLY_ID, (a) => import("../charref/charref-flow.mjs").then((m) => m.applyCharRefPick(a)), actorCard("AIIMG.Hold.CharRef"));
  } catch (e) { console.error("moinens-ai-gen | waiting Now pictures: batch handlers", e); }
}
