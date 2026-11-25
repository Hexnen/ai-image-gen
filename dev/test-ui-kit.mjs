// UX phase 3 (I-13, I-6): the gen kit's pure parts (scripts/ui-kit/*): wallet numbers, meter words, pill/chip/card
// markup and escaping. Node, no Foundry (English fallbacks; one test with a fake Polish game.i18n).
// Run from the module folder: node dev/test-ui-kit.mjs
import assert from "node:assert/strict";
import * as kit from "../scripts/ui-kit/index.mjs";

const { walletState, committedFromBatches, meterText, moneyMeterHTML, statusPillHTML, statusOf, costChipHTML,
  slotCardHTML, tierPickerHTML, whenPickerHTML, buildUiApi, UI_VERSION, esc } = kit;

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("committedFromBatches: running batches only, minus what ingest booked", () => {
  const recs = [
    { status: "pending", estimatedCost: 0.4 },
    { status: "cancelling", estimatedCost: 0.2, ingest: { cost: 0.05 } },
    { status: "submitting", estimatedCost: 0.1 },
    { status: "done", estimatedCost: 9 },
    { status: "error", estimatedCost: 9 },
    { status: "pending", estimatedCost: 0.1, ingest: { cost: 0.5 } }, // booked more than reserved: never negative
    null
  ];
  assert.equal(Math.round(committedFromBatches(recs) * 1000) / 1000, 0.65);
  assert.equal(committedFromBatches(), 0);
});

await test("walletState: no limit is a state, not a warning", () => {
  const s = walletState({ usage: { day: 1, month: 5 }, limits: { monthly: 0 }, committed: 0.5, order: 0.2 });
  assert.equal(s.hasCap, false);
  assert.equal(s.state, "none");
  assert.equal(s.remaining, null);
  assert.deepEqual(s.bar, { spent: 0, committed: 0, order: 0 });
  assert.equal(s.block, null);
  assert.match(meterText(s).note, /No monthly limit/);
});

await test("walletState: segments add up and are clamped to the cap", () => {
  const s = walletState({ usage: { month: 30 }, limits: { monthly: 60 }, committed: 6, order: { cost: 3, mode: "batch", source: "table" } });
  assert.deepEqual(s.bar, { spent: 50, committed: 10, order: 5 });
  assert.equal(s.remaining, 24);
  assert.equal(s.after, 21);
  assert.equal(s.state, "ok");
  assert.equal(s.block, null);
  const over = walletState({ usage: { month: 55 }, limits: { monthly: 60 }, committed: 4, order: 3 });
  assert.equal(over.state, "over");
  assert.equal(over.over, 2);
  assert.equal(Math.round((over.bar.spent + over.bar.committed + over.bar.order) * 10) / 10, 100);
  assert.equal(over.block.which, "monthly", "the limit check agrees");
  const t = meterText(over);
  assert.match(t.note, /\$2\.00 over the limit/);
  assert.equal(t.noteTone, "error");
  // already over before this order: "limit reached", not a misleading "over by"
  const spentOver = meterText(walletState({ usage: { month: 0.14 }, limits: { monthly: 0.1 }, order: 0.003 }));
  assert.match(spentOver.note, /Limit reached/);
});

await test("walletState: warn at 80 %, over with no order when the cap is used up", () => {
  assert.equal(walletState({ usage: { month: 40 }, limits: { monthly: 50 } }).state, "warn");
  assert.equal(walletState({ usage: { month: 30 }, limits: { monthly: 50 }, committed: 20 }).state, "over");
  assert.equal(walletState({ usage: { month: 10 }, limits: { monthly: 50 } }).state, "ok");
  // with an order, "over" follows the limit check (strictly more than the cap)
  assert.equal(walletState({ usage: { month: 49 }, limits: { monthly: 50 }, order: 1 }).state, "warn");
});

await test("walletState: another limit (daily / per image) blocks and the meter says which", () => {
  const s = walletState({ usage: { day: 1.9, month: 2 }, limits: { monthly: 60, daily: 2 }, order: { cost: 0.2 } });
  assert.equal(s.state, "ok");
  assert.equal(s.block.which, "daily");
  const t = meterText(s);
  assert.match(t.note, /Stopped by the daily limit/);
  assert.match(t.day, /today \$1\.90 of \$2\.00/);
  const p = walletState({ usage: {}, limits: { perRequest: 0.05 }, order: { cost: 0.3, count: 3 } });
  assert.equal(p.block.which, "perRequest");
});

await test("meterText: money precision is shared; learned vs table source is said", () => {
  const s = walletState({ usage: { month: 1 }, limits: { monthly: 10 }, order: { cost: 0.04, source: "learned", n: 14 } });
  const t = meterText(s);
  assert.equal(t.sum, "$1.00 of $10.00", "budget figures in cents (R-14: never $50.000)");
  assert.match(t.legend.at(-1).text, /this order up to ~\$0\.040/, "the order keeps its own precision");
  assert.equal(meterText(walletState({ usage: { month: 0.001 }, limits: {} })).sum, "<$0.01");
  assert.match(t.source, /last 14/);
  assert.match(meterText(walletState({ usage: {}, limits: {}, order: { cost: 0.5, source: "table" } })).source, /price list/);
  assert.equal(meterText(walletState({ usage: {}, limits: {} })).legend.length, 1);
});

await test("moneyMeterHTML: bar only with a cap, escaped, limit link only when blocked", () => {
  const ok = moneyMeterHTML({ usage: { month: 30 }, limits: { monthly: 60 }, committed: 6, order: 3 }, { compact: true, limitAction: "openLimits" });
  assert.match(ok, /class="aiimg-kit-meter is-compact"/);
  assert.match(ok, /data-seg="committed" style="width:10%"/);
  assert.doesNotMatch(ok, /openLimits/);
  const none = moneyMeterHTML({ usage: {}, limits: {} });
  assert.doesNotMatch(none, /aiimg-kit-meter-bar/);
  assert.match(none, /data-state="none"/);
  const over = moneyMeterHTML({ usage: { month: 60 }, limits: { monthly: 60 }, order: 1 }, { limitAction: "openLimits", title: "<b>x" });
  assert.match(over, /data-action="openLimits"/);
  assert.match(over, /&lt;b&gt;x/);
});

await test("statusPill: states, aliases, icon-only keeps the word for screen readers", () => {
  for (const [a, b] of [["done", "ok"], ["pending", "running"], ["failed", "error"], ["cancelled", "none"], ["pick", "pick"], ["???", "none"]]) {
    assert.equal(statusOf(a), b);
  }
  const h = statusPillHTML("pending", { iconOnly: true });
  assert.match(h, /data-state="running"/);
  assert.match(h, /aria-label="In progress"/);
  assert.doesNotMatch(h, /aiimg-kit-pill-text/);
  assert.match(statusPillHTML("ok", { label: "<i>" }), /&lt;i&gt;/);
});

await test("costChip: one price, source in the tooltip, mode word", () => {
  const h = costChipHTML({ cost: 0.042, source: "learned", n: 5, mode: "batch" });
  assert.match(h, /up to ~\$0\.042/);
  assert.match(h, /data-source="learned"/);
  assert.match(h, /last 5 like it/);
  assert.match(h, /fa-clock/);
  assert.match(costChipHTML(0), />\?</, "unknown price is ?, never $0.00");
  assert.match(costChipHTML({ cost: 1, source: "table" }, { showSource: true }), /aiimg-kit-chip-src/);
});

await test("slotCard + pickers: escaped, actions carry data-*", () => {
  const h = slotCardHTML({ img: "a\"b.webp", label: "Joy <3", status: "pick", versions: 3, cost: { cost: 0.1, mode: "fast" },
    actions: [{ action: "gen", label: "Go", icon: "fa-solid fa-play", primary: true, data: { exprKey: "joy" } }] });
  assert.match(h, /src="a&quot;b\.webp"/);
  assert.match(h, /Joy &lt;3/);
  assert.match(h, /data-expr-key="joy"/);
  assert.match(h, /3 versions/);
  assert.match(h, /is-primary/);
  const tp = tierPickerHTML({ tiers: [{ id: "draft", price: "$0.01" }, { id: "good" }], selected: "good" });
  assert.match(tp, /value="good" checked/);
  assert.match(tp, /<b>Draft<\/b><small>\$0\.01<\/small>/);
  const wp = whenPickerHTML({ selected: "batch", batch: { disabled: true } });
  assert.match(wp, /value="batch" checked disabled/);
});

await test("Polish words through game.i18n with plural forms", () => {
  const pl = {
    "AIIMG.Kit.Versions.one": "{n} wersja", "AIIMG.Kit.Versions.few": "{n} wersje", "AIIMG.Kit.Versions.many": "{n} wersji",
    "AIIMG.Kit.Status.running": "W toku"
  };
  globalThis.game = { i18n: { lang: "pl", has: (k) => k in pl, localize: (k) => pl[k], format: (k, d) => pl[k].replace(/\{(\w+)\}/g, (m, x) => d[x]) } };
  try {
    assert.equal(kit.plural("AIIMG.Kit.Versions", 1), "1 wersja");
    assert.equal(kit.plural("AIIMG.Kit.Versions", 3), "3 wersje");
    assert.equal(kit.plural("AIIMG.Kit.Versions", 5), "5 wersji");
    assert.match(statusPillHTML("pending"), /W toku/);
  } finally { delete globalThis.game; }
});

await test("buildUiApi: versioned, frozen, extras added", () => {
  const api = buildUiApi({ wallet: () => 1 });
  assert.equal(api.version, UI_VERSION);
  assert.ok(Object.isFrozen(api));
  assert.equal(typeof api.moneyMeterHTML, "function");
  assert.equal(api.wallet(), 1);
  assert.equal(esc(`<"'&>`), "&lt;&quot;&#39;&amp;&gt;");
});

await test("moneyMeterHTML line: one row, legend folded into the bar tooltip, no source line (R-14)", () => {
  const { moneyMeterHTML } = kit;
  const html = moneyMeterHTML({ usage: { month: 30 }, limits: { monthly: 60 }, committed: 6, order: { cost: 3, source: "table" } }, { line: true });
  assert.match(html, /class="aiimg-kit-meter is-compact is-line"/);
  assert.ok(!html.includes("aiimg-kit-meter-legend"), "no legend list");
  assert.ok(!html.includes("aiimg-kit-meter-src"), "no source line");
  assert.match(html, /aiimg-kit-meter-bar"[^>]*data-tooltip="[^"]*spent \$30\.00[^"]*"/);
  assert.match(html, /left after this order/);
});

await test("bugfix L-7: order.requests: per-image / batch-size per request, daily / monthly on the whole order", () => {
  const order = { cost: 0.5, count: 9, requests: [{ cost: 0.1, count: 1 }, { cost: 0.4, count: 8, batch: true }] };
  const st = (limits) => walletState({ usage: { day: 0, month: 0 }, limits: { monthly: 100, ...limits }, order });
  assert.equal(st({ perRequest: 0.09 }).block?.which, "perRequest", "the $0.10 Teraz request is over $0.09");
  assert.equal(st({ perRequest: 0.1 }).block, null, "partia image = 0.40 / 8 = 0.05; the other is exactly at the cap");
  assert.equal(st({ batchSize: 7 }).block?.which, "batchSize");
  assert.equal(st({ batchSize: 8 }).block, null);
  assert.equal(st({ daily: 0.45 }).block?.which, "daily");
  assert.equal(st({ monthly: 0.49 }).block?.which, "monthly");
  // without requests: the old single check (order.perImage / mode) is unchanged
  const old = walletState({ usage: {}, limits: { perRequest: 0.09 }, order: { cost: 0.5, count: 9, perImage: 0.1 } });
  assert.equal(old.block?.which, "perRequest");
  assert.deepEqual(kit.normalizeOrder({ cost: 1, requests: [null, { cost: -1, count: 0 }] }).requests, [{ cost: 0, count: 1, batch: false }]);
  assert.deepEqual(kit.normalizeOrder(2).requests, []);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
