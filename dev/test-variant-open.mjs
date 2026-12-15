// "+ wariant" on another level while the variant window of the scene has no level yet (its first prepare is still out, or
// failed: the default level has no picture): the open window turns to the level asked for (bughunt6 AG6-u2).
import { register } from "node:module";
import assert from "node:assert/strict";

const STUBS = {
  "../redact.mjs": "export const safeMessage = (s) => String(s);",
  "../limits.mjs": "export const limitStatus = () => null; export const limitMessage = () => ''; export const openLimitSettings = () => {};",
  "../ui-kit/meter.mjs": "export const moneyMeterHTML = () => '';",
  "../ui-kit/live.mjs": "export const liveWallet = () => null;",
  "../ui-kit/util.mjs": "export const fmtSafe = (k) => k; export const loc = (k) => k; export const rerender = () => {};",
  "../image-cost.mjs": "export const fmtUsd = (v) => String(v);",
  "../upscale/upscale-core.mjs": "export const jobProgress = () => null; export const todoTiles = () => [];",
  "../sync/scope.mjs": "export const scope = () => ({ on() {}, dispose() {} });",
  "./variant-flow.mjs": "export async function variantsOf() { throw new Error('noMap'); } export async function prepareVariant() { throw new Error('noMap'); }"
};
register(`data:text/javascript,${encodeURIComponent(`
  const STUBS = ${JSON.stringify(STUBS)};
  export async function resolve(spec, ctx, next) {
    if (ctx.parentURL?.endsWith("/variant/variant-app.mjs") && spec in STUBS) return { url: "data:text/javascript," + encodeURIComponent(STUBS[spec]), shortCircuit: true };
    return next(spec, ctx);
  }`)}`);

const instances = new Map();
class App {
  constructor(o) { this.options = o; instances.set(o.id, this); }
  render() {} bringToFront() {}
}
globalThis.foundry = { applications: { api: { ApplicationV2: App, HandlebarsApplicationMixin: (b) => b }, instances } };
globalThis.game = { user: { isGM: true }, i18n: { lang: "en" } };
globalThis.ui = { notifications: { warn() {} } };

const { VariantApp } = await import("../scripts/variant/variant-app.mjs");
const scene = { id: "s1", name: "S", getFlag: () => null };
const win = VariantApp.open({ scene });
await new Promise((r) => setTimeout(r, 20));
assert.equal(win.levelId, "", "the first prepare failed: no level yet");
assert.equal(VariantApp.open({ scene, levelId: "theatre1" }), win);
assert.equal(win.levelId, "theatre1", "the open window turns to the level asked for");
assert.equal(VariantApp.open({ scene }), win);
assert.equal(win.levelId, "theatre1", "no level asked for: it stays");
console.log("variant window: level asked for is taken while the window has none: ok");
