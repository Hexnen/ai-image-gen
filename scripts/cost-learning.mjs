// Cost estimates that learn from the call log.
// The built-in price tables are deliberately cautious. Once the log holds enough REAL (billed) costs for the same
// kind of request, those replace the table: shown as-is in the UI, and with a safety margin for the budget limits.
// Pure functions first (testable without Foundry), then the small stateful part (cache + log hook).
import { estimateBatchCost, textTokenPrice, textTokens } from "./batch/cost.mjs";

export const MIN_SAMPLES = 3;      // fewer real runs than this: keep using the table
export const WINDOW = 20;          // newest samples per key that count
export const OUTLIER = 3;          // a sample further than this factor from the median is ignored
export const LIMIT_MARGIN = 1.25;  // limits use median × margin (never less than the most expensive of the last 3 runs)

const KINDS = new Set(["fast", "test", "batch-result"]);

const refsBucket = (n) => {
  const v = Math.max(0, Math.floor(Number(n) || 0));
  return v >= 5 ? "5+" : String(v);
};

/** Fast, tests and API calls are billed at sync rates; batch results at batch rates. They are never mixed. */
export const modeOfKind = (kind) => (kind === "batch-result" ? "batch" : "sync");

/**
 * Key of a "kind of request" whose cost is comparable. Works for a log entry and for a configuration alike
 * (size as "WxH" or width/height). OpenAI cost follows quality and size; Gemini follows image size and thinking;
 * OpenRouter only the model. Reference images matter (they are billed as input), so they are part of the key.
 */
export function learnKey(p, mode = "sync") {
  const size = p.size ?? (p.width && p.height ? `${p.width}x${p.height}` : "");
  const refs = refsBucket(p.refsCount ?? p.refs);
  if (p.provider === "openai") return ["openai", p.model, p.quality || "", size, refs, mode].join("|");
  if (p.provider === "gemini") return ["gemini", p.model, p.imageSize || "", p.thinkingLevel || "", refs, mode].join("|");
  return [p.provider, p.model, refs, mode].join("|");
}

export function median(values) {
  const a = values.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

/** Entries that carry a real, billed, per-image cost (never a free local run: costKind "free", cost 0). */
export function isSample(e) {
  return !!e && e.status === "ok" && e.costKind === "actual" && Number(e.cost) > 0 && KINDS.has(e.kind) && !!e.provider && !!e.model;
}

/**
 * The part of a sample's cost that is its prompt's text (fix 2026-12-09, second alleys paint run: the learned price was the
 * median of whole costs, so a perspective prompt ~900 characters longer got the same price and the estimate was 2.5-4 % low):
 * the logged text tokens (input minus its image part, `tokens.in - tokens.img`) at the table's text rate; 0 when the log does
 * not split them or the provider's table does not price the prompt (then the whole cost counts as the rest, as before).
 * Gemini too since 2026-12-08 (tokens.img from usage promptTokensDetails / input_tokens_by_modality, the model's input rate).
 */
export function textCostOf(e, mode = modeOfKind(e?.kind)) {
  const price = textTokenPrice(e?.provider, mode, e?.model);
  const inT = Number(e?.tokens?.in), img = Number(e?.tokens?.img);
  return price > 0 && Number.isFinite(inT) && Number.isFinite(img) && inT >= img ? (inT - img) * price : 0;
}

/**
 * @param {object[]} entries log entries (any order)
 * @returns {Map<string,{median:number, n:number, max3:number, base:number, baseMax3:number, split:boolean}>} per key; only keys with at least
 *   `minSamples` usable runs. median: of the newest `window` samples without outliers; max3: the dearest of the 3 newest raw
 *   samples; base / baseMax3: the same of the costs WITHOUT their prompt text (textCostOf), so a request with a longer or
 *   shorter prompt is priced as base + its own text (learnedPrice); split = every sample counted had its prompt text logged
 *   apart (else learnedPrice keeps the median of whole costs)
 */
export function summarize(entries, { minSamples = MIN_SAMPLES, window = WINDOW, outlier = OUTLIER } = {}) {
  const groups = new Map();
  const sorted = [...entries].filter(isSample).sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0)); // newest first
  for (const e of sorted) {
    const mode = modeOfKind(e.kind);
    const k = learnKey(e, mode);
    const g = groups.get(k) ?? [];
    // split: the log separates this sample's prompt text (tokens.in / tokens.img); an older Gemini row without tokens.img is
    // not split, its base still holds the text, so a group with one never adds the prompt's text again (learnedPrice)
    const split = textTokenPrice(e.provider, mode, e.model) > 0 && Number.isFinite(Number(e.tokens?.in)) && Number.isFinite(Number(e.tokens?.img));
    if (g.length < window) g.push({ cost: Number(e.cost), base: Number(e.cost) - textCostOf(e, mode), split });
    groups.set(k, g);
  }
  const out = new Map();
  for (const [k, list] of groups) {
    const m0 = median(list.map((x) => x.cost));
    const kept = list.filter((x) => x.cost <= m0 * outlier && x.cost >= m0 / outlier);
    if (kept.length < minSamples) continue;
    out.set(k, {
      median: median(kept.map((x) => x.cost)), n: kept.length, max3: Math.max(...list.slice(0, 3).map((x) => x.cost)),
      base: median(kept.map((x) => x.base)), baseMax3: Math.max(...list.slice(0, 3).map((x) => x.base)),
      split: kept.every((x) => x.split) && list.slice(0, 3).every((x) => x.split)
    });
  }
  return out;
}

/** Value used for the budget limits: median with a margin, never below the dearest of the last 3 runs. */
export const learnedLimit = (l) => Math.max(l.median * LIMIT_MARGIN, l.max3);

/**
 * The learned price of one request whose prompt is `promptChars` long: {display, limit}. Known length (and a provider whose
 * table prices the prompt): the learned cost without prompt text (`base`) + this prompt's text at the table's rate (the
 * table's own textTokens), the limit with the margin, never below the dearest of the last 3 runs (as base) + this text.
 * Unknown length: the median of whole costs, as before (learnedLimit).
 */
export function learnedPrice(l, { provider, model, mode = "sync", promptChars } = {}) {
  const price = textTokenPrice(provider, mode, model);
  if (!(price > 0) || !Number.isFinite(promptChars) || !Number.isFinite(l?.base) || l?.split === false) return { display: l.median, limit: learnedLimit(l) };
  const text = textTokens(promptChars) * price, display = l.base + text;
  return { display, limit: Math.max(display * LIMIT_MARGIN, l.baseMax3 + text) };
}

// ---- stateful part: cache refreshed from the log ----

let learned = new Map();

export function setLearned(map) { learned = map instanceof Map ? map : new Map(); }

/** Learned stats for one request (config-like params), or null when there are too few real runs. */
export function lookupLearned(params, mode = "sync") {
  return learned.get(learnKey(params, mode)) ?? null;
}

/** Rebuild the cache from the call log (GM only: players have no log). */
export async function refreshLearned() {
  try {
    const { readLog } = await import("./call-log.mjs");
    setLearned(summarize(await readLog()));
  } catch (e) {
    console.warn("moinens-ai-gen | cost learning: could not read the log", e);
  }
  return learned;
}

let timer = null;
/** Start learning: build now and again (debounced) whenever the log changes. */
export async function initCostLearning() {
  Hooks.on("aiImageGen.logUpdate", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timer = null; refreshLearned(); }, 500);
    timer?.unref?.(); // Node (tests) only
  });
  return refreshLearned();
}

/** An item's prompt length: `promptChars` when given, else the length of its `prompt` (the text the batch sends). */
const itemPromptChars = (it) => (Number.isFinite(it?.promptChars) ? it.promptChars : typeof it?.prompt === "string" ? it.prompt.length : undefined);

/**
 * Cost of a batch, the same two ways as one image (generate-flow estimateInfo, the windows' price): `display` = the expected
 * price (what the windows show), `limit` = for the LIMITS and reservations. Per item the learned (batch-rate) price when known,
 * else the cautious table; both price the item's prompt text (its `promptChars`, else its `prompt`'s length).
 * (fix 2026-12-10: the batch was priced without its prompt text, a ~12,800-character sketch prompt (~3,200 text tokens) as
 * 150 tokens: $0.044 against the window's $0.051 and a real $0.053)
 * @param {{prompt?:string, promptChars?:number, refs?:any[], width?:number, height?:number, quality?:string, imageSize?:string,
 *   thinkingLevel?:string}[]} items
 * @returns {{display:number, limit:number}}
 */
export function estimateBatchInfo(provider, model, items) {
  let display = 0, limit = 0;
  for (const it of items) {
    const promptChars = itemPromptChars(it);
    const l = lookupLearned({
      provider, model, width: it.width, height: it.height, quality: it.quality,
      imageSize: it.imageSize, thinkingLevel: it.thinkingLevel, refsCount: it.refs?.length ?? 0
    }, "batch");
    if (l) {
      const p = learnedPrice(l, { provider, model, mode: "batch", promptChars });
      display += p.display; limit += p.limit;
    } else {
      const t = estimateBatchCost(provider, model, [{ ...it, promptChars }]);
      display += t; limit += t;
    }
  }
  return { display, limit };
}

/** Cost of a batch for the LIMITS (estimateBatchInfo `limit`). */
export const estimateBatchLimit = (provider, model, items) => estimateBatchInfo(provider, model, items).limit;

/** Short label for where an estimate comes from ("from 7 runs" / "table estimate"). */
export function sourceTag(source, n) {
  return source === "learned"
    ? game.i18n.format("AIIMG.Cost.FromRuns", { n })
    : game.i18n.localize("AIIMG.Cost.Table");
}
