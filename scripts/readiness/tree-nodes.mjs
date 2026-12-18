// The facts of one character's tree (GM): for each node its state, pictures, price and what can be done there. Column
// nodes come from the readiness registry exactly as the table shows them (status, plan price); the extra nodes read the
// owners' own records and estimators. The table's "other pictures" column and its "only with gaps" read the same nodes
// without prices (actorOverview), so the list and the tree always agree. Nothing is generated here: tree-view.mjs
// buttons open the owner's window or go through the board's one plan confirm.
import { MODULE_ID } from "../constants.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { historyOf } from "../history.mjs";
import { sheetFor, sheetForRun, describeRun, charRefState } from "../charref/charref-flow.mjs";
import { configKeyFor, samePath } from "../history-core.mjs";
import { cutoutEnabled, cutoutOf, settingsFor as cutoutSettings, estimateCutout, TH_ID } from "../cutout/cutout-flow.mjs";
import { backgroundSettings, recordsOf } from "../background/background-flow.mjs";
import { hasTexture } from "../background/background-core.mjs";
import { upscaleEnabled } from "../upscale/upscale-entry.mjs";
import { pipelineSettings } from "../pipeline/pipeline-run.mjs";
import { locf as L } from "../ui-kit/util.mjs";
import { labelOf, GAP_STATES } from "./registry.mjs";
import { cleanSpec } from "./plan.mjs";
import { unwanted, wants } from "./recipes.mjs";
import { planCell, holdText } from "./plan-engine.mjs";
import { realImage } from "./aigen-status.mjs";
import { descriptionOf } from "./descriptions.mjs";
import { buildTree, sheetState, upscaleState, cutoutState, currentCutout, backgroundState, bustState, extraOff, gapSummary } from "./tree-core.mjs";
import { routeUrl } from "../route.mjs";

const ICONS = { description: "fa-solid fa-align-left", sheet: "fa-solid fa-id-card", upscale: "fa-solid fa-up-right-and-down-left-from-center", cutout: "fa-solid fa-scissors", background: "fa-solid fa-image", bust: "fa-solid fa-user-large" };
export const nodeLabel = (key) => L(`AIIMG.Tree.Node.${key}`);

const imageSize = (src) => new Promise((res) => {
  const i = new Image();
  i.onload = () => res({ w: i.naturalWidth || 1024, h: i.naturalHeight || 1024 });
  i.onerror = () => res({ w: 1024, h: 1024 });
  i.src = routeUrl(src);
});

const safe = async (fn, fallback) => { try { return await fn(); } catch (e) { console.warn(`${MODULE_ID} | tree`, e); return fallback; } };

// preparing an upscale reads the picture in its worker: the price is kept for a minute across live re-renders
const prices = new Map();
async function upscalePrice(k, make) {
  const hit = prices.get(k);
  if (hit && Date.now() - hit.at < 60_000) return { usd: hit.usd };
  const usd = await make();
  prices.set(k, { at: Date.now(), usd });
  return { usd };
}

async function columnNode(entry, actor, row, status, ctx, { priced, pictures }) {
  const state = status?.state ?? "error";
  const off = unwanted(entry, row.recipe, state);
  const pc = entry.manual ? null : planCell(actor.uuid, entry.key);
  const node = {
    key: entry.key, column: true, label: labelOf(entry), icon: entry.icon, manual: entry.manual, state, off,
    detail: status?.detail ?? "", title: status?.title ?? "", deps: entry.deps,
    // a plan owns it: the same words as the table cell's tooltip
    planned: pc ? { state: pc.job.state, tip: pc.job.state === "waiting" ? holdText(pc.plan, pc.job) : L(`AIIMG.Plan.Cell.${pc.job.state}Tip`) } : null,
    thumbs: pictures && entry.previews ? await safe(async () => (await entry.previews(actor)) ?? [], []) : [],
    price: null, cost: 0, spec: null, planError: "", needsDescription: false
  };
  if (priced && entry.plan && !off && !node.planned && GAP_STATES.includes(state)) {
    try {
      const out = await entry.plan(actor, row.recipe, ctx);
      const spec = cleanSpec((Array.isArray(out) ? out : [])[0], { column: entry.key, module: entry.module, actorUuid: actor.uuid, actorName: actor.name });
      if (spec) {
        node.spec = spec;
        node.deps = spec.deps;   // what this run is really made from (a strip without an anchor: the portrait)
        if (spec.deps.length === 1) node.from = spec.deps[0];
        node.cost = spec.est.cost;
        node.price = { usd: spec.est.cost };
        node.needsDescription = spec.needs === "description";
      }
    } catch (e) { node.planError = String(e?.message ?? e); }
  }
  return node;
}

async function extraNodes(actor, key, thActive, { recipe, priced }) {
  const out = [];
  const add = (k, facts) => {
    const n = { key: k, label: nodeLabel(k), icon: ICONS[k], column: false, state: "missing", detail: "", title: "", thumbs: [], price: null, cost: 0, optional: false, ...facts };
    n.off = !!recipe && extraOff(k, n.state, (column) => wants(recipe, column));
    if (n.off) n.cost = 0;
    out.push(n);
  };
  const img = actor.img;
  const hasPortrait = realImage(img);
  const desc = descriptionOf(actor.uuid);
  const cfg = key ? getConfig(key) : null;
  add("description", { state: desc ? "ready" : "missing", optional: hasPortrait || !key, text: desc, thumbs: (cfg?.refs ?? []).filter((p) => typeof p === "string" && p), typeKey: key });
  if (!key) return out;

  const ref = charRefState(actor);
  const sheet = sheetState({ path: ref.path });
  const sheetRun = priced ? await safe(() => describeRun(actor, ref), null) : null;
  const sheetPrice = sheet.state === "ready" ? null : sheetRun;
  // what a new sheet would really be made from (never the description), and which runs send the one in use
  const roles = sheetRun?.plan.map((x) => x.role !== "subject" ? x.role : x.path === actor.img ? "portrait" : x.path === actor.prototypeToken?.texture?.src ? "token" : "outside") ?? [];
  const sent = (target) => !!sheetForRun(actor, configKeyFor(key, target));
  add("sheet", {
    ...sheet, optional: true, thumbs: ref.path ? [ref.path] : [], inUse: !!sheetFor(actor), sentWith: { portrait: sent("portrait"), token: sent("token") },
    madeFrom: roles, from: roles.includes("portrait") ? "portrait" : roles.includes("token") ? "token" : sheet.state === "ready" ? "portrait" : "",
    price: sheetPrice ? { usd: sheetPrice.est.limit } : null, cost: sheetPrice?.est.limit ?? 0
  });

  const { figure, composite } = recordsOf(actor);
  const cut = cutoutOf(actor);
  const pipe = pipelineSettings(key);

  const current = currentCutout({ img, figure, composite, cutout: cut });
  const upOn = hasPortrait ? await safe(() => upscaleEnabled(actor, "img"), false) : true;
  const up = await safe(async () => {
    const { targetFor, readState, prepareUpscale, estimateRun } = await import("../upscale/upscale-flow.mjs");
    const t = targetFor(actor, { field: "img" });
    const st = readState(t);
    const s = upscaleState({ enabled: upOn, img, figure, composite, result: st?.result ?? "", cutoutSrc: cut?.src ?? "" });
    let price = null;
    // the window's own numbers (nothing is sent): tiles x the model's price; the local engine is free
    if (priced && s.state === "missing" && hasPortrait) price = await safe(() => upscalePrice(`${actor.uuid}|${img}|${key}`, async () => estimateRun(await prepareUpscale(t, { sweep: false })).total ?? 0), { unknown: true });
    return { ...s, thumbs: s.state === "ready" && st?.result ? [st.result] : [], price };
  }, { state: "n-a", thumbs: [], price: null });
  add("upscale", { ...up, optional: true, cost: up.price?.usd ?? 0 });

  const cutS = cutoutState({ enabled: await safe(() => cutoutEnabled(actor), false), img, figure, composite, cutout: cut });
  let cutUsd = 0;
  if (priced && hasPortrait && cutS.state !== "ready" && cutS.state !== "n-a") {
    const { w, h } = await imageSize(img);
    cutUsd = await safe(() => estimateCutout(cutoutSettings(key), w, h), null);
  }
  // the current portrait's cutout; an outdated one is only shown (marked so), never offered as anything's source
  const cutFile = current?.path || cut?.path || figure?.cutout || "";
  add("cutout", { ...cutS, optional: !pipe.cutout, thumbs: cutS.state !== "missing" && cutFile ? [cutFile] : [], price: cutUsd === null ? { unknown: true } : { usd: cutUsd }, cost: cutUsd ?? 0 });

  const bgS = backgroundState({ texture: hasTexture(backgroundSettings(key)), img, figure, composite });
  add("background", { ...bgS, optional: !pipe.background, thumbs: composite?.path ? [composite.path] : [], price: { usd: 0 } });

  if (thActive) {
    const art = actor.getFlag(TH_ID, "art");
    const b = bustState({ art, img, figure, composite, history: historyOf(actor, "portrait") });
    const usable = current && cutS.state === "ready" ? { cutout: current.path, portrait: current.portrait, previous: [cut?.path, ...(cut?.history ?? [])].filter(Boolean) } : null;
    add("bust", { state: b.state, detail: b.detail ?? "", optional: !pipe.bust, thumbs: b.picture ? [b.picture] : [], price: { usd: 0 }, usable, source: typeof art?.base === "string" ? art.base : "" });
  }
  return out;
}

/**
 * The tree of one actor: `row` = the board's row (recipe), `columns` = registry entries, `statuses` = Map(column ->
 * status). Returns ordered nodes (tree-core buildTree). `priced` false = no prices or plans; `pictures` = ask the
 * columns for their previews (default: with prices).
 */
export async function actorTree(actor, { row, columns, statuses, description, priced = true, pictures = priced }) {
  const key = (() => { try { return resolveTypeKey(actor) || ""; } catch { return ""; } })();
  const thActive = !!game.modules.get(TH_ID)?.active;
  const cols = await Promise.all(columns.map((c) => columnNode(c, actor, row, statuses.get(c.key), { description }, { priced, pictures })));
  const extras = await extraNodes(actor, key, thActive, { recipe: row.recipe, priced });
  // the picture Talking Heads paints the anchor from (its sourceOf): the one recorded with the bust, else the portrait
  const source = extras.find((n) => n.key === "bust")?.source ?? "";
  const anchor = cols.find((n) => n.key === "anchor");
  if (anchor) Object.assign(anchor, { source: source || (realImage(actor.img) ? actor.img : ""), older: !!source && !samePath(source, actor.img) });
  return buildTree([...extras, ...cols]);
}

/** One table row's overview: {gaps (all, the tree's own count), extras: the nodes the table has no column for,
 *  thumbs: Map(column -> pictures), the tree's own previews}. */
export async function actorOverview(actor, { row, columns, statuses }) {
  const nodes = await actorTree(actor, { row, columns, statuses, priced: false, pictures: true });
  return { gaps: gapSummary(nodes).gaps, extras: nodes.filter((n) => !n.column), thumbs: new Map(nodes.filter((n) => n.column).map((n) => [n.key, n.thumbs])) };
}
