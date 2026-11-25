// UX phase 4 (I-3): ai-gen's own columns of the "Gotowość" board: portrait, token, depth (portrait map) and parallax
// (the token's own map). Statuses are the pure rules of aigen-status.mjs fed from the actor, the batch records, the Now
// jobs and the shared depth index. Plans price exactly what the generate dialog would (tiers.mjs + estimateInfo, the
// one price the limits check); runs go through the existing flows only (runBatch / generateCandidates + the pick
// preview / runDepth with its download question), never around them.
import { MODULE_ID } from "../constants.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { effectiveConfig, estimateInfo, runBatch, generateCandidates, estimateTotalInfo } from "../generate-flow.mjs";
import { supportsBatchFor } from "../providers/index.mjs";
import { tierChoice, kindOfTypeKey, TIERS } from "../tiers.mjs";
import { tierOverrides } from "../generate-choices.mjs";
import { configKeyFor, resolveTargets, FIELD } from "../history-core.mjs";
import { historyOf } from "../history.mjs";
import { listBatches } from "../batch/record.mjs";
import { listNowJobs } from "../workshop/registry.mjs";
import { depthIndex } from "../depth/depth-index.mjs";
import { slotActivity, portraitState, tokenState, depthState, parallaxState, realImage } from "./aigen-status.mjs";
import { tierOf } from "./recipes.mjs";
import { descriptionOf, saveDescription } from "./descriptions.mjs";

const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
const tokenSrc = (a) => String(a?.prototypeToken?.texture?.src ?? "");
const typeKeyOf = (a) => { try { return resolveTypeKey(a) || ""; } catch { return ""; } };
const depthOn = (key) => { try { return !!getConfig(key).depth?.enabled; } catch { return false; } };

/** detail code -> the short cell word. */
const detailText = (d) => (d ? (game.i18n.has(`AIIMG.Ready.Detail.${d}`) ? L(`AIIMG.Ready.Detail.${d}`) : d) : "");
const withText = (s, titleKey) => ({ ...s, detail: detailText(s.detail), title: s.title || (titleKey ? L(titleKey) : "") });

function activity(actor, field, token) {
  try {
    return slotActivity({ records: listBatches(), nowJobs: listNowJobs(), uuid: actor.uuid, field, token, current: field === FIELD.token ? tokenSrc(actor) : actor.img });
  } catch { return null; }
}

/** The overrides a recipe tier gives for an image type (the generate dialog's own rule). */
function tierOverridesFor(key, tier) {
  if (!tier || tier === "type") return {};
  const base = getConfig(key);
  const kind = kindOfTypeKey(key);
  const choices = Object.fromEntries(TIERS.map((t) => [t, tierChoice(kind, t, { base })]));
  return tierOverrides(tier, choices);
}

/** One picture of `key` at the recipe's tier and mode: the spec's mode, est and the overrides used. */
function priceOne(actor, key, recipe, column) {
  const tier = tierOf(recipe, column);
  const ov = tierOverridesFor(key, tier);
  const cfg = effectiveConfig(key, ov);
  const mode = recipe?.mode === "batch" && supportsBatchFor(cfg.provider, cfg.model) ? "batch" : "fast";
  const i = estimateInfo(cfg, cfg.refs?.length ?? 0, mode === "batch" ? "batch" : "sync");
  return { tier, ov, mode, est: { cost: i.limit, low: i.display, source: i.source, n: i.n } };
}

/** Images of one target column (portrait / token): plan + run through the generate flow. */
function imageColumn({ key: column, order, target, icon }) {
  const field = target === "token" ? FIELD.token : FIELD.portrait;
  const keyFor = (actor) => { const k = typeKeyOf(actor); return k ? configKeyFor(k, target) : ""; };
  return {
    key: column, module: MODULE_ID, order, icon,
    label: () => L(`AIIMG.Ready.Col.${column}`),
    applies: (actor) => !!typeKeyOf(actor),
    deps: [],
    recipe: { tiers: true },
    status(actor) {
      const act = activity(actor, field, target === "token");
      const s = target === "token"
        ? tokenState({ img: actor.img, tokenImg: tokenSrc(actor), activity: act, portraitHistory: historyOf(actor, "portrait") })
        : portraitState({ img: actor.img, activity: act });
      return withText(s, s.state === "stale" ? "AIIMG.Ready.Tip.tokenOld" : s.detail === "same" ? "AIIMG.Ready.Tip.tokenSame" : "");
    },
    open: (actor) => import("../generate-dialog.mjs").then((m) => m.GenerateDialog.open(actor, { target })),
    plan(actor, recipe, ctx = {}) {
      const key = keyFor(actor);
      if (!key) return [];
      const p = priceOne(actor, key, recipe, column);
      const description = String(ctx.description?.(actor) ?? descriptionOf(actor.uuid)).trim();
      const spec = {
        column, actorUuid: actor.uuid, actorName: actor.name, count: 1, mode: p.mode, tier: p.tier, deps: [],
        label: L("AIIMG.Ready.Plan.one", { what: L(`AIIMG.Ready.Col.${column}`) }), est: p.est,
        params: { typeKey: key, target, description }
      };
      if (!description) spec.needs = "description";
      return [spec];
    },
    async run(specs) {
      const ok = [], failed = [];
      const { PickApp } = await import("../pick-app.mjs");
      for (const s of specs) {
        try {
          const doc = await fromUuid(s.actorUuid);
          if (!doc) throw new Error(L("AIIMG.Ready.Err.gone"));
          const key = s.params.typeKey;
          const overrides = tierOverridesFor(key, s.tier);
          const description = String(s.params.description ?? "").trim();
          if (!description) throw new Error(L("AIIMG.Ready.Block.description"));
          saveDescription(doc.uuid, description);   // the dialog opens with it next time
          const targets = resolveTargets(s.params.target, { uuid: doc.uuid, documentName: "Actor" });
          if (s.mode === "batch") {
            await runBatch(doc, description, { count: 1, overrides, typeKey: key, targets });
          } else {
            // owner decision B: Teraz always previews (Use / Discard / Again next to the current image)
            const res = await generateCandidates(doc, description, { count: 1, overrides, typeKey: key });
            if (!res.candidates.length) throw new Error(res.failed?.[0]?.error ?? "no image");
            const runCfg = effectiveConfig(key, overrides);
            PickApp.open({
              document: doc, candidates: res.candidates, meta: res.meta, source: "memory", targets,
              regenerate: () => generateCandidates(doc, description, { count: 1, overrides, typeKey: key }),
              regenerateInfo: () => ({ count: 1, cost: estimateTotalInfo(doc, { count: 1, mode: "fast", cfg: runCfg, typeKey: key }).cost })
            });
          }
          ok.push(s.id);
        } catch (e) { failed.push({ id: s.id, error: String(e?.message ?? e) }); }
      }
      return { ok, failed };
    }
  };
}

/** A depth map for an image of the actor (portrait or token), made through runDepth like the depth window does. */
async function runDepthFor(path, typeKey, approvedCost) {
  const [{ runDepth }, { normalizeDepth }] = await Promise.all([import("../depth/run.mjs"), import("../depth-settings.mjs")]);
  const d = normalizeDepth(getConfig(typeKey).depth ?? {}, { webgpu: !!navigator.gpu });
  const { DialogV2 } = foundry.applications.api;
  const ask = (title, text) => DialogV2.confirm({ window: { title }, content: `<p>${foundry.utils.escapeHTML(text)}</p>`, rejectClose: false, modal: true });
  return runDepth({
    path, depth: d, typeKey,
    ui: {
      // a model download is its own consent (size named); never answered for the GM
      confirmDownload: (items) => ask(L("AIIMG.DepthRun.DlTitle"), items.map((i) => `${i.repo} ${i.dtype} ${i.sizeMB} MB`).join(", ")),
      // the board's confirm already approved this map's price; a dearer real estimate (over 1.5x) is asked again
      confirmPaid: (est) => ((est?.usd ?? 0) <= approvedCost * 1.5 + 1e-9 ? Promise.resolve(true)
        : ask(L("AIIMG.DepthRun.PaidTitle"), `${est.modelLabel}: ~$${(est.usd ?? 0).toFixed(3)}`))
    }
  });
}

/** Price of one depth map of a type: generative = one picture of its depth model; browser / ComfyUI = free. */
function depthPrice(typeKey) {
  const d = getConfig(typeKey).depth ?? {};
  if (d.engine !== "generative") return { count: 0, est: { cost: 0, low: 0, source: "table", n: 0 } };
  const g = d.gen ?? {};
  const cfg = { provider: g.provider || "openai", model: g.model, quality: g.quality, imageSize: g.imageSize, width: 1024, height: 1024 };
  const i = estimateInfo(cfg, g.styleRef ? 2 : 1, "sync");
  return { count: 1, est: { cost: i.limit, low: i.display, source: i.source, n: i.n } };
}

function depthColumn({ key: column, order, icon, ofToken }) {
  const pathOf = (a) => (ofToken ? tokenSrc(a) : a.img);
  return {
    key: column, module: MODULE_ID, order, icon,
    label: () => L(`AIIMG.Ready.Col.${column}`),
    applies: (actor) => !!typeKeyOf(actor),
    deps: [ofToken ? "token" : "portrait"],
    async status(actor) {
      const key = typeKeyOf(actor);
      const enabled = depthOn(key);
      const p = pathOf(actor);
      const map = enabled && realImage(p) ? await depthIndex.lookup(p).catch(() => null) : null;
      if (ofToken) {
        const s = parallaxState({ enabled, img: actor.img, tokenImg: p, map });
        return withText(s, s.detail === "off" ? "AIIMG.Ready.Tip.depthOff" : s.detail === "same" ? "AIIMG.Ready.Tip.parallaxSame" : "AIIMG.Ready.Tip.parallax");
      }
      const hist = historyOf(actor, "portrait");
      const s = depthState({ enabled, img: p, map, imageAt: hist[0]?.next && hist[0].next === p ? hist[0].at : 0 });
      return withText(s, s.detail === "off" ? "AIIMG.Ready.Tip.depthOff" : s.state === "stale" ? "AIIMG.Ready.Tip.depthOld" : "");
    },
    async open(actor) {
      const key = typeKeyOf(actor);
      if (!depthOn(key)) return import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: key }));
      const p = pathOf(actor);
      const map = realImage(p) ? await depthIndex.lookup(p).catch(() => null) : null;
      if (map) {
        const { openParallax, typeParallax } = await import("../parallax/entry.mjs");
        return openParallax({ image: p, depths: [{ name: map.depth.split("/").pop(), path: map.depth, format: map.format }], parallax: typeParallax(key) });
      }
      return import("../depth/depth-app.mjs").then((m) => m.DepthApp.open({ path: realImage(p) ? p : "", typeKey: key }));
    },
    plan(actor) {
      const key = typeKeyOf(actor);
      if (!key || !depthOn(key)) return [];
      if (ofToken && realImage(tokenSrc(actor)) && tokenSrc(actor) === actor.img) return [];
      const pr = depthPrice(key);
      return [{
        column, actorUuid: actor.uuid, actorName: actor.name, count: pr.count, mode: "fast", tier: "type", deps: [ofToken ? "token" : "portrait"],
        label: L(pr.count ? "AIIMG.Ready.Plan.depthPaid" : "AIIMG.Ready.Plan.depthFree"), est: pr.est, params: { typeKey: key, ofToken: !!ofToken }
      }];
    },
    async run(specs) {
      const ok = [], failed = [];
      for (const s of specs) {   // one after another: the browser engine loads one model, maps are not parallel work
        try {
          const doc = await fromUuid(s.actorUuid);
          const p = doc ? pathOf(doc) : "";
          if (!realImage(p)) throw new Error(L("AIIMG.Ready.Block.missing", { what: L(`AIIMG.Ready.Col.${ofToken ? "token" : "portrait"}`) }));
          const r = await runDepthFor(p, s.params.typeKey, s.est.cost);
          if (r?.cancelled) throw new Error(L("AIIMG.Ready.Err.cancelled"));
          depthIndex.invalidate?.(p);
          ok.push(s.id);
        } catch (e) { failed.push({ id: s.id, error: String(e?.message ?? e) }); }
      }
      return { ok, failed };
    }
  };
}

/** Register ai-gen's four columns on a registry. */
export function registerAigenColumns(registry) {
  registry.register(imageColumn({ key: "portrait", order: 10, target: "portrait", icon: "fa-solid fa-user" }));
  registry.register(imageColumn({ key: "token", order: 20, target: "token", icon: "fa-solid fa-circle-user" }));
  registry.register(depthColumn({ key: "depth", order: 30, icon: "fa-solid fa-mountain", ofToken: false }));
  registry.register(depthColumn({ key: "parallax", order: 40, icon: "fa-solid fa-cube", ofToken: true }));
}
