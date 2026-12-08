// Sketch agent (2026-12-08): the "before" price of one GM message, from the price table (scripts/anthropic/pricing.mjs).
// PURE. A typical message: ~5 model requests (build in batches, check, look, fix, answer); each request reads the cached
// prefix (tools + rules) and the history so far and writes what is new; one picture (view_sketch) of ~1,400 tokens. The
// real cost of every request is booked from the API's usage (after).
//
// Calibration (v2, 2026-12-08): the first real test (Sonnet 5.5 driving the tools on six scenarios) used about 600-1,000
// output tokens per request (thinking + tool inputs), not the 2,500 assumed before, so the window's range overstated a
// message several times. TYPICAL now takes 900; once the conversation has finished messages, the estimate uses ITS OWN
// averages (output per request, requests per message: observedOf) instead of the table.
import { priceFor, estimateTokens } from "../../anthropic/pricing.mjs";

export const TYPICAL = Object.freeze({ requests: 5, outPerRequest: 900, resultPerRequest: 700, images: 1, imageTokens: 1400, gmTokens: 120 });
/** The range: fewest / most requests of a message (a small edit … a big building with fixes). */
export const RANGE = Object.freeze({ low: 3, high: 8 });

/**
 * The conversation's own averages, from the session record (harness: usage {output}, turns [{requests}]); null before
 * the first finished message. Clamped to sane bounds (one odd message must not make the estimate absurd).
 * @returns {{outPerRequest:number, requests:number, messages:number} | null}
 */
export function observedOf(record) {
  const turns = (record?.turns ?? []).filter((t) => Number(t?.requests) > 0);
  if (!turns.length) return null;
  const requests = turns.reduce((s, t) => s + Number(t.requests), 0);
  const out = turns.reduce((s, t) => s + (Number(t?.usage?.output) || 0), 0);
  if (!(out > 0)) return null;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  return { outPerRequest: Math.round(clamp(out / requests, 200, 4000)), requests: Math.round(clamp(requests / turns.length, 1, 12) * 10) / 10, messages: turns.length };
}

/**
 * @param {{model:string, prefixTokens:number, sketchTokens?:number, historyTokens?:number, warmPrefix?:boolean, warmHistory?:boolean,
 *   cacheTtl?:"1h"|"5m", observed?:{outPerRequest:number, requests:number}|null}} o
 * @returns {{usd:number, low:number, high:number, parts:object}}  low/high: RANGE requests (around the observed count when known)
 */
export function typicalMessageCost(o, base = TYPICAL) {
  const t = o.observed ? { ...base, outPerRequest: o.observed.outPerRequest, requests: Math.max(1, Math.round(o.observed.requests)) } : base;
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
  const low = o.observed ? Math.max(1, Math.min(RANGE.low, t.requests - 2)) : RANGE.low, high = o.observed ? Math.max(RANGE.high, t.requests + 3) : RANGE.high;
  return { usd: round(run(t.requests)), low: round(run(low)), high: round(run(high)), parts: { prefixTokens: o.prefixTokens, sketchTokens: o.sketchTokens ?? 0, outPerRequest: t.outPerRequest, requests: t.requests, observed: !!o.observed } };
}

/** Tokens of the static prefix (tools + system parts). */
export const prefixTokensOf = ({ tools, rules, digest }) => estimateTokens(JSON.stringify(tools ?? [])) + estimateTokens(rules ?? "") + estimateTokens(digest ?? "");

/** Cost per finished message of a conversation (the window's "after"): {n, avg, last} in USD; null before the first. */
export function perMessage(record) {
  const turns = (record?.turns ?? []).filter((t) => Number(t?.requests) > 0);
  if (!turns.length) return null;
  const sum = turns.reduce((s, t) => s + (Number(t.usd) || 0), 0);
  return { n: turns.length, avg: sum / turns.length, last: Number(turns.at(-1).usd) || 0 };
}
