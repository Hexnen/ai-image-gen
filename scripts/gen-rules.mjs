// Pure rules of the Generate dialog and the budget limits (no Foundry, no DOM: tested in dev/test-gen-rules.mjs).
// One estimate feeds the dialog, the buttons and the limit check; errors are sorted into kinds with one next step each.

/** Order the limits are checked in (the first one broken is reported). */
export const LIMIT_ORDER = Object.freeze(["perRequest", "batchSize", "daily", "monthly"]);

const pos = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
/** A limit value: 0, empty or invalid = no limit (Infinity). */
export const capOf = (v) => pos(v) || Infinity;

/**
 * Would this run break a limit? The per-request limit means the same on every provider: the estimated cost of ONE
 * image (OpenAI sends n images in one request, Gemini/OpenRouter n requests; both are checked per image).
 * @param {object} p
 * @param {number} p.est      estimated cost of the whole run (USD), the same number the dialog shows
 * @param {number} [p.count]  images in the run
 * @param {boolean} [p.batch] a Batch submission (the batch-size limit applies)
 * @param {number} [p.perImage] cost of one image; default est / count
 * @param {{day:number, month:number}} p.usage  booked spend today / this month
 * @param {number} [p.committed] estimates of requests in flight and batches still running (not booked yet)
 * @param {{daily?:number, monthly?:number, perRequest?:number, batchSize?:number}} p.limits raw setting values (0 = none)
 * @returns {null|{which:string, cap:number, spent:number, committed:number, remaining:number, est:number, perImage:number, count:number}}
 */
export function evaluateLimits({ est, count = 1, batch = false, perImage, usage = {}, committed = 0, limits = {} }) {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const total = pos(est);
  const one = pos(perImage) || total / n;
  const pend = pos(committed);
  const base = { est: total, perImage: one, count: n, committed: pend };
  const cap = (k) => capOf(limits[k]);
  if (one > cap("perRequest")) return { ...base, which: "perRequest", cap: cap("perRequest"), spent: 0, remaining: cap("perRequest") };
  if (batch && n > cap("batchSize")) return { ...base, which: "batchSize", cap: cap("batchSize"), spent: 0, remaining: cap("batchSize") };
  for (const [which, spentRaw] of [["daily", usage.day], ["monthly", usage.month]]) {
    const c = cap(which);
    const spent = pos(spentRaw);
    if (spent + pend + total > c) return { ...base, which, cap: c, spent, remaining: Math.max(0, c - spent - pend) };
  }
  return null;
}

/** "$0.032" / "$1.25": three decimals below 10 cents, so small prices do not read as $0.00; four below a cent
 *  (2026-12-06: a $0.0006 Runware cutout read as $0.001). `decimals` (optional) forces a count, so figures shown side by
 *  side match (see moneyDecimals). */
export function fmtMoney(v, decimals) {
  const x = Number(v) || 0;
  const a = Math.abs(x);
  const d = Number.isInteger(decimals) ? decimals : a > 0 && a < 0.01 ? 4 : a > 0 && a < 0.1 ? 3 : 2;
  return `$${x.toFixed(d)}`;
}

/**
 * p2fix R-14: decimals for money figures shown side by side: three when any non-zero one is below 10 cents (so it does
 * not read as $0.00), four when one is below a cent, else two. `fmtMoney(v, moneyDecimals(all))` keeps a group consistent.
 */
export function moneyDecimals(values = []) {
  const xs = values.map((v) => Math.abs(Number(v) || 0)).filter((x) => x > 0);
  return xs.some((x) => x < 0.01) ? 4 : xs.some((x) => x < 0.1) ? 3 : 2;
}

/**
 * Why the run buttons are off, before any click (nothing is logged for these). First entry = the main reason.
 * @returns {{id:"noKey"|"noDescription"|"emptyPrompt"|"tooManyRefs"|"limit", action?:string}[]}
 */
export function runBlockers({ hasKey = true, description = "", prompt = "", refsTotal = 0, maxRefs = Infinity, limit = null } = {}) {
  const out = [];
  if (!hasKey) out.push({ id: "noKey", action: "openKeys" });
  if (!String(description).trim()) out.push({ id: "noDescription" });
  else if (!String(prompt).trim()) out.push({ id: "emptyPrompt" });
  if (refsTotal > maxRefs) out.push({ id: "tooManyRefs" });
  if (limit) out.push({ id: "limit", action: "openLimits" });
  return out;
}

/**
 * What a run button will do, so the label can say it (F29).
 * Teraz (owner decision B): 1 version always opens a preview next to the current image (nothing is applied before
 * "Use"); more versions open the picker. Batch (owner decision A): 1 version applies by itself when the batch ends
 * (old image to history, undo offered; if the image changed meanwhile it waits for a pick); more versions wait for a pick.
 * The third argument (the old "preview first" option) is ignored.
 * @returns {"previewNow"|"pickNow"|"applyLater"|"pickLater"}
 */
export function runOutcome(mode, count = 1) {
  if (mode === "batch") return count > 1 ? "pickLater" : "applyLater";
  return count === 1 ? "previewNow" : "pickNow";
}

const MODERATION = /moderation|safety[ _]system|content[ _]policy|\bSAFETY\b|IMAGE_SAFETY|PROHIBITED_CONTENT|BLOCKLIST|RECITATION|content_filter|flagged|blocked \(/i;
const NO_IMAGE = /brak obrazu|no image|brak b64_json|returned fewer images/i;
const KEY = /invalid[_ ]api[_ ]key|incorrect api key|api key not valid|API_KEY_INVALID|no api key|brak klucza|unauthori[sz]ed|invalid authentication|PERMISSION_DENIED|non-ascii character/i;
const QUOTA = /insufficient_quota|exceeded your (current )?quota|billing|credits?\b.*(insufficient|exhausted)|payment required/i;
const RATE = /rate[ _-]?limit|too many requests|RESOURCE_EXHAUSTED/i;
// the provider layer's own texts (providers/util.mjs normalizeError), for errors whose name got lost on the way
const TIMEOUT = /timed out|timeout/i;
const NETWORK = /no network connection|could not read the provider's response|failed to fetch|networkerror/i;
const SERVER = /overloaded|UNAVAILABLE|internal error|server error|bad gateway|service unavailable/i;

/** HTTP status from the error object or from "… HTTP 401: …" in its message. */
export function statusOf(e) {
  const s = Number(e?.status);
  if (Number.isInteger(s) && s >= 100) return s;
  const m = /HTTP (\d{3})\b/.exec(String(e?.message ?? e ?? ""));
  return m ? Number(m[1]) : 0;
}

/**
 * Sort an error into a kind with one next step.
 * @returns {{kind:string, action:""|"editDescription"|"openKeys"|"openLimits"|"retry"}}
 */
export function classifyError(e) {
  const msg = String(e?.message ?? e ?? "");
  const name = e?.name ?? "";
  const status = statusOf(e);
  const r = (kind, action = "") => ({ kind, action });
  if (name === "AbortError" || /^cancell?ed\.?$/i.test(msg.trim())) return r("cancelled");
  if (name === "LimitError" || e?.aiimgLimit) return r("limit", "openLimits");
  if (name === "ApiKeyError" || e?.code === "no-key" || status === 401) return r("key", "openKeys");
  if (MODERATION.test(msg)) return r("moderation", "editDescription");
  if (status === 402 || QUOTA.test(msg)) return r("quota");
  if (status === 429 || RATE.test(msg)) return r("rate", "retry");
  if (name === "TimeoutError" || (!status && TIMEOUT.test(msg))) return r("timeout", "retry");
  if (name === "NetworkError" || (!status && NETWORK.test(msg))) return r("network", "retry");
  if (status === 403 || KEY.test(msg)) return r("key", "openKeys");
  if (status >= 500 || SERVER.test(msg)) return r("server", "retry");
  if (NO_IMAGE.test(msg)) return r("noImage", "editDescription");
  return r("other");
}
