// UX phase 0 (F5): free "Sprawdź" check of an API key from the keys window. One GET to a listing endpoint that costs
// nothing (models list / key info); never an image or text generation. PURE apart from the injected fetch: node-tested
// by dev/test-key-probe.mjs with a fake fetch. The key never appears in the result or in any message.
import { checkApiKey } from "./key-check.mjs";
import { ANTHROPIC_VERSION } from "./enhance/anthropic.mjs";
import { RUNWARE_URL, authTask } from "./runware/runware-core.mjs";

/** provider -> free request (url + headers; GET unless `method`). Every one is a read-only listing / auth call.
 *  Runware has no GET listing: its `authentication` task alone (no inference, nothing billed;
 *  https://runware.ai/docs/models-api/authentication) answers 200 for a good key, 401 invalidApiKey for a bad one. */
export const PROBES = Object.freeze({
  openai: (key) => ({ url: "https://api.openai.com/v1/models", headers: { Authorization: `Bearer ${key}` } }),
  gemini: (key) => ({ url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", headers: { "x-goog-api-key": key } }),
  openrouter: (key) => ({ url: "https://openrouter.ai/api/v1/key", headers: { Authorization: `Bearer ${key}` } }),
  anthropic: (key) => ({
    url: "https://api.anthropic.com/v1/models?limit=1",
    headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "anthropic-dangerous-direct-browser-access": "true" }
  }),
  runware: (key) => ({
    url: RUNWARE_URL, method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify([authTask(key)])
  })
});

export const canProbe = (provider) => Object.hasOwn(PROBES, provider);

/** Result state from an HTTP status (+ body text for Gemini, which answers a wrong key with 400 API_KEY_INVALID). */
export function probeState(status, body = "") {
  if (status >= 200 && status < 300) return "ok";
  if (status === 401) return "auth";
  if (status === 400 && /API_KEY_INVALID|API key not valid/i.test(String(body))) return "auth";
  if (status === 403) return "forbidden";
  if (status === 429) return "rate";
  if (status >= 500) return "server";
  return "unknown";
}

/**
 * Check one key. @returns {Promise<{state:string, status?:number}>}
 * states: ok | empty | bad-format | auth | forbidden | rate | server | network | timeout | unknown | unsupported
 * "empty" and "bad-format" never send anything.
 */
export async function probeKey(provider, rawKey, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (!canProbe(provider)) return { state: "unsupported" };
  const { key, ok } = checkApiKey(rawKey);
  if (!key) return { state: "empty" };
  if (!ok) return { state: "bad-format" };
  const req = PROBES[provider](key);
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(req.url, { method: req.method ?? "GET", headers: req.headers, ...(req.body ? { body: req.body } : {}), signal: ctl?.signal, credentials: "omit", cache: "no-store" });
    let body = "";
    if (!res.ok) { try { body = await res.text(); } catch { /* no body */ } }
    return { state: probeState(res.status, body), status: res.status };
  } catch (e) {
    if (e?.name === "AbortError") return { state: "timeout" };
    return { state: "network" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
