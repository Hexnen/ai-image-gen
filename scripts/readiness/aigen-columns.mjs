// UX phase 4 (I-3): ai-gen's own columns of the "Gotowość" board: portrait, token, depth (portrait map) and parallax
// (the token's own map). Statuses are the pure rules of aigen-status.mjs fed from the actor, the batch records, the Now
// jobs and the shared depth index. Plans price exactly what the generate dialog would (tiers.mjs + estimateInfo, the
// one price the limits check); runs go through the existing flows only (prepareBatch + submitBatch = runBatch / generateCandidates + the pick
// preview / runDepth with its download question), never around them. The character sheet goes along by the generate
// dialog's rule (charref sheetForRun: in use and not switched off for the type), and the price counts it.
import { MODULE_ID } from "../constants.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { effectiveConfig, estimateInfo, prepareBatch, runFast, generateCandidates, estimateTotalInfo, commitCandidate, loadRefs } from "../generate-flow.mjs";
import { submitBatch } from "../batch/index.mjs";
import { supportsBatchFor } from "../providers/index.mjs";
import { tierChoice, kindOfTypeKey, TIERS } from "../tiers.mjs";
import { tierOverrides } from "../generate-choices.mjs";
import { configKeyFor, resolveTargets, FIELD } from "../history-core.mjs";
import { historyOf } from "../history.mjs";
import { listBatches } from "../batch/record.mjs";
import { listNowJobs } from "../workshop/registry.mjs";
import { depthIndex, encodeDataPath } from "../depth/depth-index.mjs";
import { tokenDepthImage } from "../parallax/token-frame-core.mjs";
import { slotActivity, portraitState, tokenState, depthState, parallaxState, realImage, withinApproved } from "./aigen-status.mjs";
import { tierOf, optionsOf } from "./recipes.mjs";
import { descriptionOf, saveDescription } from "./descriptions.mjs";
import { locf as L } from "../ui-kit/util.mjs";
import { depthOnFor } from "../depth-settings.mjs";
import { sheetForRun, loadSheet } from "../charref/charref-flow.mjs";
import { depthPriceInfo } from "../depth/price.mjs";
import { settleHeld } from "../batch/now-hold.mjs";
import { fmtUsd } from "../image-cost.mjs";

const tokenSrc = (a) => String(a?.prototypeToken?.texture?.src ?? "");
/** 2026-12-06: the picture the token's parallax reads its map for (token-parallax attach): a Tokenizer-framed token's
 *  unframed picture, not the framed file (a map of the framed file was never used: Allen the Alien had no parallax). */
const tokenDepthSrc = (a) => tokenDepthImage(a?.prototypeToken, MODULE_ID);
const typeKeyOf = (a) => { try { return resolveTypeKey(a) || ""; } catch { return ""; } };
// one rule with the pipeline (depth-settings.mjs depthOnFor): the Depth tab, or the Pipeline tab's Depth step (actor types)
const depthOn = (key) => { try { return depthOnFor(getConfig(key), { actor: true }); } catch { return false; } };

/**
 * When the Data file `key` (decoded: depthIndex.keyOf) was last written, by the server's clock: HEAD's Last-Modified in
 * ms. 0 = unknown (a URL, a data: source, a missing file, no header): that is never "older".
 */
export async function fileTime(key) {
  if (!key || /^[a-z][a-z0-9+.-]*:/i.test(key)) return 0;
  try {
    const res = await fetch(foundry.utils.getRoute(encodeDataPath(key)), { method: "HEAD", cache: "no-store" });
    const t = res.ok ? Date.parse(res.headers.get("last-modified") ?? "") : NaN;
    return Number.isFinite(t) ? t : 0;
  } catch { return 0; }
}

/** When the picture and its map were written (both by the server's clock), for "the map is older than its picture". */
async function writeTimes(path, map) {
  if (!map) return {};
  const [imageAt, mapAt] = await Promise.all([fileTime(depthIndex.keyOf(path)), fileTime(map.depth)]);
  return { imageAt, mapAt };
}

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

/** One picture of `key` at the recipe's tier and mode: the spec's mode, est and the overrides used. `extra` = references
 *  sent on top of the type's own (the token: the portrait, p4fix R-10). */
function priceOne(actor, key, recipe, column, extra = 0) {
  const tier = tierOf(recipe, column);
  const ov = tierOverridesFor(key, tier);
  const cfg = effectiveConfig(key, ov);
  const mode = recipe?.mode === "batch" && supportsBatchFor(cfg.provider, cfg.model) ? "batch" : "fast";
  const i = estimateInfo(cfg, (cfg.refs?.length ?? 0) + extra, mode === "batch" ? "batch" : "sync");
  return { tier, ov, mode, est: { cost: i.limit, low: i.display, source: i.source, n: i.n } };
}

/** Recipe option (phase 4.2, I-5): a Teraz picture of a plan waits for the GM's pick in the preview ("wait"), or the
 *  first version is used at once ("first", for walk-away runs: the plan goes on without the GM). */
export const PICK_CHOICES = Object.freeze(["wait", "first"]);
const pickOf = (recipe) => (optionsOf(recipe, MODULE_ID).pick === "first" ? "first" : "wait");
const failOf = (id, e) => ({ id, error: String(e?.message ?? e), ...(e?.aiimgLimit ? { code: "limit" } : e?.code === "slots" ? { code: "slots" } : {}) });

/**
 * p4fix R-10: the token is made FROM the portrait (one more reference: the actor's portrait at run time, i.e. the one the
 * GM picked), so it waits for the portrait in a plan and never shows a different person.
 */
const TOKEN_DEPS = ["portrait"];
/** p4fix R-15: a window a plan waits on comes on top once it is drawn (the board may be in front of it). */
export const frontSoon = (app) => { for (const ms of [60, 400]) setTimeout(() => { if (app?.rendered) app.bringToFront?.(); }, ms); };
async function portraitRef(doc) {
  if (!realImage(doc.img)) throw new Error(L("AIIMG.Ready.Block.missing", { what: L("AIIMG.Ready.Col.portrait") }));
  return (await loadRefs([doc.img]))[0];
}

/** Images of one target column (portrait / token): plan + run through the generate flow. */
function imageColumn({ key: column, order, target, icon }) {
  const field = target === "token" ? FIELD.token : FIELD.portrait;
  const keyFor = (actor) => { const k = typeKeyOf(actor); return k ? configKeyFor(k, target) : ""; };
  const deps = target === "token" ? TOKEN_DEPS : [];
  const extra = target === "token" ? 1 : 0;
  return {
    key: column, module: MODULE_ID, order, icon,
    label: () => L(`AIIMG.Ready.Col.${column}`),
    applies: (actor) => !!typeKeyOf(actor),
    deps,
    // the "Teraz: versions" choice is offered once (on the portrait); the token follows the same recipe value
    recipe: target === "token" ? { tiers: true } : { tiers: true, options: [{ key: "pick", type: "select", label: () => L("AIIMG.Plan.Opt.pick"), default: "wait",
      choices: () => PICK_CHOICES.map((v) => ({ value: v, label: L(`AIIMG.Plan.Opt.pick_${v}`) })) }] },
    status(actor) {
      const act = activity(actor, field, target === "token");
      const s = target === "token"
        ? tokenState({ img: actor.img, tokenImg: tokenSrc(actor), activity: act, portraitHistory: historyOf(actor, "portrait") })
        : portraitState({ img: actor.img, activity: act });
      return withText(s, s.state === "stale" ? "AIIMG.Ready.Tip.tokenOld" : s.detail === "same" ? "AIIMG.Ready.Tip.tokenSame" : "");
    },
    previews: (actor) => [target === "token" ? tokenSrc(actor) : actor.img].filter(realImage),
    open: (actor) => import("../generate-dialog.mjs").then((m) => m.GenerateDialog.open(actor, { target })),
    plan(actor, recipe, ctx = {}) {
      const key = keyFor(actor);
      if (!key) return [];
      const p = priceOne(actor, key, recipe, column, extra + (sheetForRun(actor, key) ? 1 : 0));
      const description = String(ctx.description?.(actor) ?? descriptionOf(actor.uuid)).trim();
      const spec = {
        column, actorUuid: actor.uuid, actorName: actor.name, count: 1, mode: p.mode, tier: p.tier, deps,
        label: L("AIIMG.Ready.Plan.one", { what: L(`AIIMG.Ready.Col.${column}`) }), est: p.est,
        labelKey: "AIIMG.Ready.Plan.one", labelData: { what: { i18n: `AIIMG.Ready.Col.${column}` } },
        params: { typeKey: key, target, description, pick: pickOf(recipe) }
      };
      if (!description) spec.needs = "description";
      return [spec];
    },
    /**
     * Partia: every actor's picture of this column in ONE batch per provider + model (phase 4.2, adversary TH #1: slots
     * follow the work, not stage x actor). Teraz: one after another; a plan's picture waits for the GM's pick in the
     * preview (its id is returned in `picks`), unless the recipe says "Bierz pierwszą wersję".
     */
    async run(specs) {
      const ok = [], failed = [], picks = [], pickInfo = {};
      const { PickApp } = await import("../pick-app.mjs");
      const groups = new Map();   // provider|model -> {provider, model, items, ids}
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
          const sheetSrc = sheetForRun(doc, key);
          const sheetRef = sheetSrc ? await loadSheet(sheetSrc) : null;
          let extraRefs = target === "token" ? [await portraitRef(doc)] : [];
          // with a sheet the prompt names each image's role (current-ref subjectPrompt) and calls the further ones style
          // only: the token's portrait then goes first, as the subject
          let subjectRef = null;
          if (sheetRef && extraRefs.length) { [subjectRef] = extraRefs; extraRefs = []; }
          const refs = { extraRefs, subjectRef, sheetRef };
          const sentRefs = extraRefs.length + (subjectRef ? 1 : 0) + (sheetRef ? 1 : 0);
          if (s.mode === "batch") {
            const b = await prepareBatch(doc, description, { count: 1, overrides, typeKey: key, targets, ...refs });
            const gk = `${b.provider}|${b.model}`;
            const g = groups.get(gk) ?? { provider: b.provider, model: b.model, items: [], ids: [] };
            g.items.push(...b.items); g.ids.push(s.id);
            groups.set(gk, g);
            continue;
          }
          if (s.params.pick === "first") {
            // a walk-away plan: the first version is used at once (history keeps the previous picture; undo stays)
            await runFast(doc, description, { overrides, typeKey: key, targets, ...refs });
            ok.push(s.id);
            continue;
          }
          // owner decision B: Teraz always previews (Use / Discard / Again next to the current image)
          const res = await generateCandidates(doc, description, { count: 1, overrides, typeKey: key, targets, ...refs });
          if (!res.candidates.length) throw new Error(res.failed?.[0]?.error ?? "no image");
          // p4fix R-20: a plan waits for this pick, maybe for hours: the paid versions go to disk now (not applied), so a
          // reload or a closed preview loses nothing; the plan reopens them from disk for free. Use reuses the saved file.
          const paths = [];
          for (const c of res.candidates) {
            try { c.savedPath = await commitCandidate(doc, c, res.meta, { apply: false }); paths.push(c.savedPath); }
            catch (e) { console.warn(`${MODULE_ID} | plan: keeping a version on disk failed`, e); }
          }
          // all on disk under the plan's own pick: the temporary copies are not needed
          if (paths.length === res.candidates.length) settleHeld(res.candidates);
          if (paths.length) pickInfo[s.id] = { paths, cost: res.candidates.reduce((a, c) => a + (Number(c.cost) || 0), 0) };
          const runCfg = effectiveConfig(key, overrides);
          const app = PickApp.open({
            document: doc, candidates: res.candidates, meta: res.meta, source: "memory", targets,
            regenerate: () => generateCandidates(doc, description, { count: 1, overrides, typeKey: key, targets, ...refs }),
            regenerateInfo: () => ({ count: 1, cost: estimateTotalInfo(doc, { count: 1, extraRefs: sentRefs, mode: "fast", cfg: runCfg, typeKey: key }).cost })
          });
          // p4fix R-15: the plan waits on this window: it comes on top of the board (which may be in front)
          frontSoon(app);
          ok.push(s.id); picks.push(s.id);
        } catch (e) { failed.push(failOf(s.id, e)); }
      }
      for (const g of groups.values()) {
        try {
          await submitBatch({ provider: g.provider, model: g.model, items: g.items, pick: false });
          ok.push(...g.ids);
        } catch (e) { for (const id of g.ids) failed.push(failOf(id, e)); }
      }
      return { ok, failed, picks, pickInfo };
    }
  };
}

/** A depth map for an image of the actor (portrait or token), made through runDepth like the depth window does. */
async function runDepthFor(path, typeKey, approvedCost, subject = null) {
  const [{ runDepth }, { normalizeDepth }] = await Promise.all([import("../depth/run.mjs"), import("../depth-settings.mjs")]);
  const d = normalizeDepth(getConfig(typeKey).depth ?? {}, { webgpu: !!navigator.gpu });
  const { DialogV2 } = foundry.applications.api;
  const ask = (title, text) => DialogV2.confirm({ window: { title }, content: `<p>${foundry.utils.escapeHTML(text)}</p>`, rejectClose: false, modal: true });
  return runDepth({
    path, depth: d, typeKey, subject,
    ui: {
      // a model download is its own consent (size named); never answered for the GM
      confirmDownload: (items) => ask(L("AIIMG.DepthRun.DlTitle"), items.map((i) => `${i.repo} ${i.dtype} ${i.sizeMB} MB`).join(", ")),
      // the board's confirm already approved this map's price; any dearer real estimate (past rounding) is asked again,
      // so a plan never passes what the GM approved on its own (p4fix R-18; was up to 1.5x)
      confirmPaid: (est) => (withinApproved(est?.usd, approvedCost) ? Promise.resolve(true)
        : ask(L("AIIMG.DepthRun.PaidTitle"), L("AIIMG.Ready.DepthDearer", { what: est?.modelLabel ?? "", price: `~${fmtUsd(est?.usd ?? 0)}`, approved: fmtUsd(Number(approvedCost) || 0) })))
    }
  });
}

/** Price of one depth map of a type (depth/price.mjs, the pipeline's price too): Runware or the image model = one paid
 *  map; browser = free. (Before 2026-12-06 Runware was planned as free here.) */
function depthPrice(typeKey) {
  const i = depthPriceInfo(getConfig(typeKey).depth);
  return { count: i.paid ? 1 : 0, est: { cost: i.cost ?? 0, low: i.low ?? 0, source: i.source, n: i.n } };
}

function depthColumn({ key: column, order, icon, ofToken }) {
  const pathOf = (a) => (ofToken ? tokenDepthSrc(a) : a.img);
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
      const times = await writeTimes(p, map);
      if (ofToken) {
        const s = parallaxState({ enabled, img: actor.img, tokenImg: p, map, ...times });
        return withText(s, s.detail === "off" ? "AIIMG.Ready.Tip.depthOff" : s.detail === "same" ? "AIIMG.Ready.Tip.parallaxSame"
          : s.state === "stale" ? "AIIMG.Ready.Tip.parallaxOld" : "AIIMG.Ready.Tip.parallax");
      }
      const s = depthState({ enabled, img: p, map, ...times });
      return withText(s, s.detail === "off" ? "AIIMG.Ready.Tip.depthOff" : s.state === "stale" ? "AIIMG.Ready.Tip.depthOld" : "");
    },
    async previews(actor) {
      const p = pathOf(actor);
      if (!realImage(p) || (ofToken && p === actor.img)) return [];
      const map = await depthIndex.lookup(p).catch(() => null);
      return map?.depth ? [map.depth] : [];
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
      if (ofToken && realImage(tokenDepthSrc(actor)) && tokenDepthSrc(actor) === actor.img) return [];
      const pr = depthPrice(key);
      return [{
        column, actorUuid: actor.uuid, actorName: actor.name, count: pr.count, mode: "fast", tier: "type", deps: [ofToken ? "token" : "portrait"],
        label: L(pr.count ? "AIIMG.Ready.Plan.depthPaid" : "AIIMG.Ready.Plan.depthFree"), labelKey: pr.count ? "AIIMG.Ready.Plan.depthPaid" : "AIIMG.Ready.Plan.depthFree",
        est: pr.est, params: { typeKey: key, ofToken: !!ofToken }
      }];
    },
    async run(specs) {
      const ok = [], failed = [];
      for (const s of specs) {   // one after another: the browser engine loads one model, maps are not parallel work
        try {
          const doc = await fromUuid(s.actorUuid);
          const p = doc ? pathOf(doc) : "";
          if (!realImage(p)) throw new Error(L("AIIMG.Ready.Block.missing", { what: L(`AIIMG.Ready.Col.${ofToken ? "token" : "portrait"}`) }));
          const r = await runDepthFor(p, s.params.typeKey, s.est.cost, { uuid: doc.uuid, name: doc.name, target: ofToken ? "token" : "portrait", caller: "readiness" });
          if (r?.cancelled) throw new Error(L("AIIMG.Ready.Err.cancelled"));
          depthIndex.invalidate?.(p);
          ok.push(s.id);
        } catch (e) { failed.push(failOf(s.id, e)); }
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
