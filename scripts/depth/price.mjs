// 2026-12-06: the ONE price of one depth map of a type's settings, for the pipeline (its Depth step and the paid
// alternative) and the readiness board (before, the board priced only the image-model engine and called Runware free).
// Same numbers the depth window confirms: Runware = its documented price at the size sent (a 2:3 portrait), the image
// model = estimateInfo of one sync picture (learned median or table), the browser = free.
import { estimateInfo } from "../generate-flow.mjs";
import { isPaidEngine } from "../depth-settings.mjs";
import { estimateTask, sendSize, DEPTH_SEND_EDGE } from "../runware/runware-core.mjs";

/**
 * @param {object} d  normalised cfg.depth (engine, gen, runware)
 * @returns {{paid:boolean, cost:number|null, low:number|null, source:string, n:number}}  cost = the limit figure
 *   (null: no estimate), low = the figure to show
 */
export function depthPriceInfo(d) {
  if (!isPaidEngine(d?.engine)) return { paid: false, cost: 0, low: 0, source: "table", n: 0 };
  if (d.engine === "runware") {
    const z = sendSize(1024, 1536, DEPTH_SEND_EDGE);
    const usd = estimateTask("depth", { model: d.runware?.model, w: z.width, h: z.height }).usd;
    return { paid: true, cost: usd, low: usd, source: "table", n: 0 };
  }
  const g = d.gen ?? {};
  try {
    const i = estimateInfo({ provider: g.provider || "openai", model: g.model, quality: g.quality, imageSize: g.imageSize, width: 1024, height: 1024 }, g.styleRef ? 2 : 1, "sync");
    return { paid: true, cost: i.limit, low: i.display, source: i.source, n: i.n };
  } catch { return { paid: true, cost: null, low: null, source: "table", n: 0 }; }
}

/** USD of one paid depth map (0 = a free engine, null = no estimate). */
export const depthPriceOf = (d) => depthPriceInfo(d).cost;
