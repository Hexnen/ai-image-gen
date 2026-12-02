// The page network guard of the live Steppe checks (steppe-live.mjs, pipeline-ask-run.mjs): a preload script (runs before any
// page script) that wraps fetch and XMLHttpRequest.open. It refuses every paid provider (OpenAI / Google / OpenRouter /
// Anthropic) and every Hugging Face URL EXCEPT the files of the pinned Steppe asset (assets.json "steppe": the public repo
// moinen/steppe-flux2-onnx-web at commit e185bfa1, P30). HF's redirect to its file CDN is followed inside the browser, past
// this wrapper. Refused hosts land in globalThis.__guardHits, allowed Steppe URLs in globalThis.__hfAllowed.
export const STEPPE_HF_PREFIX = "https://huggingface.co/moinen/steppe-flux2-onnx-web/resolve/e185bfa149457f68070dcbc28ee8111a67313ca5/";

export const GUARD = `(() => {
  const bad = /(^|\\.)(openai\\.com|googleapis\\.com|openrouter\\.ai|anthropic\\.com|huggingface\\.co|hf\\.co)$/i;
  const PIN = ${JSON.stringify(STEPPE_HF_PREFIX)};
  const fileRe = /^[A-Za-z0-9_.-]+\\.(onnx|json)$/;
  globalThis.__guardHits = []; globalThis.__hfAllowed = [];
  const check = (u) => {
    let x; try { x = new URL(u, location.href); } catch { return ""; }
    if (!bad.test(x.hostname)) return "";
    const rest = x.href.startsWith(PIN) ? x.href.slice(PIN.length) : null;
    if (rest !== null && fileRe.test(rest) && !x.search && !x.hash) { __hfAllowed.push(x.href); return ""; }
    return x.hostname + x.pathname;
  };
  const f = globalThis.fetch;
  globalThis.fetch = function (u, o) { const h = check(typeof u === "string" || u instanceof URL ? String(u) : u?.url); if (h) { __guardHits.push(h); return Promise.reject(new TypeError("guard: " + h)); } return f.call(this, u, o); };
  const op = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...r) { const h = check(String(u)); if (h) { __guardHits.push(h); throw new TypeError("guard: " + h); } return op.call(this, m, u, ...r); };
})();`;
