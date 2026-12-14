// Type editor (ImageConfigApp, config-app.mjs): context of the "Głębia" tab (W6-G) and of its generative engine (W6-I).
// C7 (2026-11-30): split out of config-app.mjs (pure: reads only the draft config it is given). The choice lists and the
// slider readout are shared with the editor (Image / Upscale tabs, live slider labels).
import { MODULE_ID } from "./constants.mjs";
import { depthEnv } from "./config-store.mjs";
import { maskChoices } from "./depth/plan.mjs";
import { gpuCaps } from "./depth/gpu-caps.mjs";
import {
  ENGINES, PRECISIONS, OUTPUT_FORMATS, RANGES, modelByKey, maskByKey, modelsFor, defaultModelKey,
  fmtMB, sizeLine, GEN_PROMPT_DEFAULT, GEN_IMAGE_SIZE_AUTO, GEN_CODES, isPaidEngine
} from "./depth-settings.mjs";
import * as providers from "./providers/index.mjs";
import { getKey } from "./settings.mjs";
import { estimateInfo } from "./generate-flow.mjs";
import { genDepthConfig, genEstimate, genModelsFor, genCalls, genCallsEstimate, genStyleUsed, perceptionOf, runwareDepthEstimate } from "./depth/generative.mjs";
import { thinkingOptions, sizeTierChoices } from "./model-choice.mjs";
import { RUNWARE, RUNWARE_LABEL, runwareModels } from "./runware/runware-core.mjs";
import { estimateSettings, fmtUsd } from "./ref-convert.mjs";
import { fmt as F, loc as L } from "./ui-kit/util.mjs";

export const ALL_QUALITIES = ["low", "medium", "high", "xhigh", "max", "auto"];
export const ALL_IMAGE_SIZES = providers.GEMINI_SIZES;
/** Readout of a depth slider: px, percent of 0..1, or two decimals (gamma). */
export const fmtSlider = (fmt, v) => {
  const n = Number(v);
  if (fmt === "px") return `${n} px`;
  if (fmt === "pct") return `${Math.round(n * 100)}%`;
  return n.toFixed(2);
};

/** W6-G: context of the "Głębia" tab. Every model shows download size, licence and a speed class marked as estimate. */
export function depthContext(cfg) {
  const env = depthEnv();
  const dp = cfg.depth;
  const model = modelByKey(dp.model);
  const mask = maskByKey(dp.mask.model);
  // D8: mask models this browser's adapter cannot run are not offered (BiRefNet lite on a 16-storage-buffer card)
  const choice = maskChoices(gpuCaps());
  const slider = (name, key, value, fmt, hint) => {
    const [min, max, step] = RANGES[name];
    const id = `aiimg-d-${name}`;
    return { id, name: key, label: L(`AIIMG.Depth.${hint?.label ?? name[0].toUpperCase() + name.slice(1)}`), value, min, max, step, fmt, text: fmtSlider(fmt, value), hint: hint?.text ? L(hint.text) : "" };
  };
  return {
    ...dp,
    ranges: RANGES,
    isBrowser: dp.engine === "browser",
    isGenerative: dp.engine === "generative",
    isRunware: dp.engine === RUNWARE,
    isPaid: isPaidEngine(dp.engine),
    gen: genContext(dp),
    runware: runwareContext(dp),
    webgpu: env.webgpu,
    webgpuText: L(env.webgpu ? "AIIMG.Depth.WebGPUYes" : "AIIMG.Depth.WebGPUNo"),
    engines: ENGINES.map((id) => ({ id, label: L(`AIIMG.Depth.Engine.${id}`), selected: id === dp.engine, experimental: id === "generative" })),
    models: modelsFor("browser").map((m) => ({
      key: m.key, id: m.id, file: m.file ?? "", label: m.label, selected: m.key === dp.model,
      isDefault: m.key === defaultModelKey("browser", env), experimental: !!m.experimental,
      download: F("AIIMG.Depth.Download", { sizes: sizeLine(m) }),
      licence: F("AIIMG.Depth.Licence", { lic: m.licence }),
      speed: F("AIIMG.Depth.SpeedLine", { speed: L(`AIIMG.Depth.Speed.${m.speed}`) }),
      note: L(`AIIMG.Depth.ModelNote.${m.note}`)
    })),
    source: model?.source ?? "",
    sourceLabel: model?.id ?? "",
    precisions: PRECISIONS.map((p) => {
      const mb = model?.sizes?.[p];
      return { id: p, selected: p === dp.precision, disabled: mb == null, label: mb == null ? p : `${p} · ${model.sizesEstimated ? "~" : ""}${fmtMB(mb)}` };
    }),
    resolutions: (model?.resolutions ?? []).map((r) => ({
      px: r.px, selected: r.px === dp.resolution, experimental: !!r.experimental, label: `${r.px} px · ${L(`AIIMG.Depth.Tier.${r.tier}`)}`
    })),
    maskUi: choice.ui,
    masks: choice.masks.map((m) => ({
      key: m.key, selected: m.key === dp.mask.model,
      label: [m.label, sizeLine(m) || L("AIIMG.Depth.SizeUnknown"), m.licence, m.experimental ? L("AIIMG.Depth.Experimental") : ""].filter(Boolean).join(" · ")
    })),
    maskNote: mask ? L(`AIIMG.Depth.MaskNote.${mask.note}`) : "",
    outputs: OUTPUT_FORMATS.map((id) => ({ id, selected: id === dp.output.format, label: L(`AIIMG.Depth.Format.${id}`) })),
    postToggles: [
      { name: "depth.post.flyingPixels", label: L("AIIMG.Depth.FlyingPixels"), checked: dp.post.flyingPixels },
      { name: "depth.post.guided", label: L("AIIMG.Depth.Guided"), checked: dp.post.guided }
    ],
    postSliders: [
      slider("edgeSnap", "depth.post.edgeSnap", dp.post.edgeSnap, "pct"),
      slider("dilatePx", "depth.post.dilatePx", dp.post.dilatePx, "px", { label: "Dilate", text: "AIIMG.Depth.DilateHint" }),
      slider("smoothPx", "depth.post.smoothPx", dp.post.smoothPx, "px", { label: "Smooth" }),
      slider("gamma", "depth.post.gamma", dp.post.gamma, "dec", { label: "Gamma", text: "AIIMG.Depth.GammaHint" })
    ],
    parallaxSliders: [
      slider("strength", "depth.parallax.strength", dp.parallax.strength, "pct"),
      slider("sway", "depth.parallax.sway", dp.parallax.sway, "pct")
    ],
    parallaxToggles: ["light", "rim", "dust"].map((k) => ({ name: `depth.parallax.${k}`, label: L(`AIIMG.Depth.${k[0].toUpperCase()}${k.slice(1)}`), checked: dp.parallax[k] }))
  };
}

/** 2026-12-06: the depth engine "runware" (Runware's depth model): its model list, key state and the price of a 2:3 portrait. */
export function runwareContext(dp) {
  const est = runwareDepthEstimate(dp, { width: 1024, height: 1536 });
  return {
    label: RUNWARE_LABEL,
    models: runwareModels("depth").map((m) => ({ id: m.id, label: m.label, selected: m.id === est.model })),
    hasKey: !!getKey(RUNWARE),
    estimate: F("AIIMG.Depth.GenEstimateRunware", { usd: fmtUsd(est.usd), w: est.size.width, h: est.size.height })
  };
}

/**
 * The Gemini size choices of a depth model (2026-12-09): "auto" first (the tier picked from the source's size; `tier` = the one it
 * gives for the sample source), then the model's own tiers. Shared by the Depth tab and the scene map's run window.
 */
export function depthSizeChoices(provider, model, current, tier = "") {
  return sizeTierChoices(provider, model, current, { autoLabel: tier ? F("AIIMG.Depth.GenSizeAutoTier", { tier }) : L("AIIMG.Depth.GenSizeAuto") });
}

/** W6-I: generative depth engine (experimental): provider, model, quality / size, prompt and a cost estimate for a 2:3 portrait. */
export function genContext(dp) {
  const g = dp.gen;
  const provList = Object.entries(providers.PROVIDERS).map(([id, p]) => ({ id, label: p.label ?? id }));
  let cfg = null, est = null;
  try {
    cfg = genDepthConfig(dp, { width: 1024, height: 1536 });
    // W6-M: a style example is a second input image (its real size is only known at run time: costed like a square 1024)
    const style = genStyleUsed(dp, cfg) ? { width: 1024, height: 1024 } : null;
    // v7: every call of one map (NB3: the depth and the normals)
    const info = genCallsEstimate(estimateInfo, cfg, genCalls(dp, cfg, { style: !!style }), "sync");
    est = genEstimate(cfg, { width: 1024, height: 1536 }, info.display, estimateSettings(), style);
  } catch (e) { console.warn(`${MODULE_ID} | depth estimate`, e); }
  const provider = cfg?.provider ?? g.provider;
  const model = providers.getModel(provider, cfg?.model ?? g.model);
  // v7: Nano Banana 3's dense perception (metric depth / grey prompt, the surface normals): only for a model that has it
  const perc = cfg ? perceptionOf({ ...dp, gen: { ...g, code: "metric", normals: true } }, cfg) : { metric: false };
  return {
    perception: perc.metric,
    codes: GEN_CODES.map((id) => ({ id, label: L(`AIIMG.Depth.GenCode_${id}`), selected: id === g.code })),
    normals: !!g.normals, align: !!g.align,
    providers: provList.map((p) => ({ ...p, selected: p.id === provider })),
    models: genModelsFor(provider).map((m) => ({ id: m.id, label: m.label ?? m.id, selected: m.id === cfg?.model })),
    qualities: provider === "openai" ? (model?.qualities ?? ALL_QUALITIES).map((q) => ({ id: q, selected: q === cfg?.quality, label: game.i18n.has(`AIIMG.Quality.${q}`) ? L(`AIIMG.Quality.${q}`) : q })) : null,
    // 2026-12-09: "auto" (the tier from the source's size; the default) or a fixed tier; the thinking level (Nano Banana 3)
    sizes: depthSizeChoices(provider, cfg?.model, cfg?.autoSize ? GEN_IMAGE_SIZE_AUTO : cfg?.imageSize),
    thinking: provider === "gemini" ? thinkingOptions(provider, cfg?.model, cfg?.thinkingLevel, L) : [],
    prompt: g.prompt,
    isDefaultPrompt: g.prompt === GEN_PROMPT_DEFAULT,
    maxLong: g.maxLong, maxLongRange: RANGES.genMaxLong,
    styleRef: g.styleRef,
    hasKey: !!getKey(provider),
    estimate: est ? F("AIIMG.Depth.GenEstimate", { usd: fmtUsd(est.usd), w: est.size.width, h: est.size.height, rw: est.ref.width, rh: est.ref.height })
      + (est.provider === "gemini" ? ` · ${F("AIIMG.Depth.GenTierLine", { tier: est.imageSize })}` : "")
      + (perc.metric && g.normals ? ` · ${L("AIIMG.Depth.GenNormalsLine")}` : "") : ""
  };
}
