// Type editor (ImageConfigApp, config-app.mjs): the paid test drawer's read-only parts: estimate, "why it cannot run",
// the live preview patch and the drawer context. C7 (2026-11-30): split out of config-app.mjs; the run / save / history
// state (and the drawer window) stays in the editor.
import * as providers from "./providers/index.mjs";
import { getKey } from "./settings.mjs";
import { buildTestPrompt, fitTestConfig, estimateTestInfo } from "./generate-flow.mjs";
import { sourceTag } from "./cost-learning.mjs";
import { usdDigits } from "./image-cost.mjs";

export const MAX_TEST_VERSIONS = 4;

/** "Estimated cost: ~0.056 USD · from 4 runs" for the drawer (same estimator as the form). */
export function testEstimate(cfg, count) {
  const i = estimateTestInfo(cfg, count);
  return game.i18n.format("AIIMG.Test.Estimate", { cost: usdDigits(i.cost), source: sourceTag(i.source, i.n) });
}

/** N10: why the test cannot run now ("" = it can): busy, no API key for the provider, or an empty prompt. */
export function testBlocked(test, cfg, prompt) {
  const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
  if (test.running) return L("AIIMG.Test.Running");
  if (!getKey(cfg.provider)) return L("AIIMG.Test.WhyNoKey", { provider: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider });
  if (!String(prompt ?? "").trim()) return L("AIIMG.Test.Empty");
  return "";
}

/** Refresh prompt / counters / estimate / run button of the open drawer in place (no re-render: focus and caret survive). */
export function updateTestPreview(el, cfg, test) {
  const prompt = buildTestPrompt(cfg, test);
  const set = (role, text) => { const n = el.querySelector(`[data-role=${role}]`); if (n) n.textContent = text; };
  set("testPrompt", prompt);
  set("testChars", game.i18n.format("AIIMG.Test.Chars", { n: prompt.length }));
  set("testRefs", game.i18n.format("AIIMG.Test.Refs", { n: cfg.refs.length }));
  set("testEstimate", testEstimate(cfg, test.count));
  el.querySelector("[data-role=testEmpty]")?.toggleAttribute("hidden", !!prompt.trim());
  // N10: the run button says why it cannot run (no key / empty prompt / busy), live while typing
  const why = testBlocked(test, cfg, prompt);
  const btn = el.querySelector("button[data-action=runTest]");
  if (btn) {
    btn.disabled = !!why || test.confirming;
    if (why) btn.dataset.tooltipText = why; else delete btn.dataset.tooltipText;
  }
}

/** Context of the docked test drawer for the test state `t` (already switched to the selected type). */
export function testContext(t, cfg) {
  const fitted = fitTestConfig(cfg);
  const prompt = buildTestPrompt(fitted, t);
  const run = t.runs.find((r) => r.id === t.shown) ?? t.runs[0];
  const fmt = usdDigits;
  return {
    open: t.open,
    description: t.description,
    name: t.name,
    type: t.type,
    counts: Array.from({ length: MAX_TEST_VERSIONS }, (_, i) => ({ value: i + 1, selected: i + 1 === t.count })),
    prompt,
    chars: game.i18n.format("AIIMG.Test.Chars", { n: prompt.length }),
    refs: game.i18n.format("AIIMG.Test.Refs", { n: fitted.refs.length }),
    empty: !prompt.trim(),
    estimate: testEstimate(fitted, t.count),
    hasKey: !!getKey(fitted.provider),
    running: t.running,
    busy: t.running || t.confirming,
    why: testBlocked(t, fitted, prompt),
    results: (run?.items ?? []).map((it, index) => ({ index, url: it.url, cost: game.i18n.format("AIIMG.Test.Cost", { cost: fmt(it.cost) }) })),
    history: t.runs.map((r) => ({
      id: r.id,
      thumb: r.items[0]?.url,
      text: r.description.length > 70 ? `${r.description.slice(0, 70)}…` : r.description || "—",
      cost: game.i18n.format("AIIMG.Test.Cost", { cost: fmt(r.cost) }),
      seconds: game.i18n.format("AIIMG.Test.Seconds", { s: (r.durationMs / 1000).toFixed(1) }),
      active: r.id === run?.id
    }))
  };
}
