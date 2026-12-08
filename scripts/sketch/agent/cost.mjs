// Sketch agent (2026-12-08): the "before" price of one GM message, from the price table (scripts/anthropic/pricing.mjs).
// PURE. A typical message: ~5 model requests (build in batches, check, look, fix, answer); each request reads the cached
// prefix (tools + rules) and the history so far and writes what is new; thinking + tool inputs ~2,500 output tokens each;
// one picture (view_sketch) of ~1,400 tokens. The real cost of every request is booked from the API's usage (after).
import { priceFor, estimateTokens } from "../../anthropic/pricing.mjs";

export const TYPICAL = Object.freeze({ requests: 5, outPerRequest: 2500, resultPerRequest: 700, images: 1, imageTokens: 1400, gmTokens: 120 });

/**
 * @param {{model:string, prefixTokens:number, sketchTokens?:number, historyTokens?:number, warmPrefix?:boolean, cacheTtl?:"1h"|"5m"}} o
 * @returns {{usd:number, low:number, high:number, parts:object}}  low/high: 3 and 8 requests
 */
export function typicalMessageCost(o, t = TYPICAL) {
  const { row } = priceFor(o.model);
  const prefixWrite = o.cacheTtl === "5m" ? row.cacheWrite5m : row.cacheWrite1h;
  const run = (requests) => {
    let usd = 0, hist = Math.max(0, Number(o.historyTokens) || 0), fresh = (Number(o.sketchTokens) || 0) + t.gmTokens;
    const histWarm = hist > 0 && o.warmHistory !== false;
    for (let i = 0; i < requests; i++) {
      usd += (o.prefixTokens || 0) * (i === 0 && !o.warmPrefix ? prefixWrite : row.cacheRead);
      usd += hist * (i === 0 && !histWarm ? row.cacheWrite5m : row.cacheRead);
      usd += fresh * row.cacheWrite5m;
      usd += t.outPerRequest * row.out;
      hist += fresh + t.outPerRequest;
      fresh = t.resultPerRequest + (i < t.images ? t.imageTokens : 0);
    }
    return usd / 1e6;
  };
  const round = (v) => Math.round(v * 10000) / 10000;
  return { usd: round(run(t.requests)), low: round(run(3)), high: round(run(8)), parts: { prefixTokens: o.prefixTokens, sketchTokens: o.sketchTokens ?? 0 } };
}

/** Tokens of the static prefix (tools + system parts). */
export const prefixTokensOf = ({ tools, rules, digest }) => estimateTokens(JSON.stringify(tools ?? [])) + estimateTokens(rules ?? "") + estimateTokens(digest ?? "");
