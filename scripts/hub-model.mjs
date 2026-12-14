// UX phase 2 (F21, F5): pure helpers of the "Moinens AI Gen" hub (hub-app.mjs). No Foundry globals: tested in node by
// dev/test-hub-model.mjs.

/** Hub sections, in order. */
export const HUB_TABS = Object.freeze(["start", "budget", "types", "advanced"]);

/** The main limit shown in Budżet; the others sit under "Dodatkowe limity" in the same section. */
export const MAIN_LIMIT = "monthly";
export const EXTRA_LIMITS = Object.freeze(["daily", "perRequest", "batchSize"]);

/**
 * Group of a moved world setting in the hub, in display order. Limits are rendered by Budżet, not here.
 * @returns {string|null} group id, or null for keys the hub shows elsewhere (limits)
 */
export function hubGroupOf(key) {
  const k = String(key ?? "");
  if (k.startsWith("limit.")) return null;
  if (k.startsWith("splash")) return "splash";
  if (k.startsWith("enhance.")) return "enhance";
  if (k.startsWith("build.")) return "build";
  if (/^portrait(Parallax|Fx)/.test(k)) return "portrait";
  if (/^token(Parallax|Fx)/.test(k)) return "token";
  if (k.startsWith("est.")) return "estimates";
  return "files"; // optimizeImages, tileFadeSeconds, anything new
}
export const HUB_GROUPS = Object.freeze(["splash", "files", "portrait", "token", "enhance", "build", "estimates"]);

/** Moved setting keys sorted into groups (group order HUB_GROUPS, keys in registration order). */
export function groupHubSettings(keys = []) {
  const out = new Map(HUB_GROUPS.map((g) => [g, []]));
  for (const k of keys) {
    const g = hubGroupOf(k);
    if (g) out.get(g).push(k);
  }
  return [...out].filter(([, list]) => list.length).map(([id, list]) => ({ id, keys: list }));
}

/** Clean a section id ("budget"); unknown = "start". */
export const cleanTab = (t) => (HUB_TABS.includes(t) ? t : "start");

/**
 * Budget view: spent against the main limit. cap 0 = no limit (the bar is hidden).
 * @returns {{cap:number, spent:number, committed:number, remaining:number|null, pct:number, state:"none"|"ok"|"warn"|"over"}}
 */
export function budgetView({ spent = 0, committed = 0, cap = 0 } = {}) {
  const s = Math.max(0, Number(spent) || 0);
  const c = Math.max(0, Number(committed) || 0);
  const lim = Math.max(0, Number(cap) || 0);
  if (!lim) return { cap: 0, spent: s, committed: c, remaining: null, pct: 0, state: "none" };
  const used = s + c;
  const pct = Math.min(100, Math.round((used / lim) * 100));
  return { cap: lim, spent: s, committed: c, remaining: Math.max(0, lim - used), pct, state: used >= lim ? "over" : pct >= 80 ? "warn" : "ok" };
}

/**
 * Which section and field a refusal points to: a limit refusal opens Budżet, with "Dodatkowe limity" open when it is
 * not the main limit.
 */
export function limitTarget(which) {
  const w = String(which ?? "");
  if (EXTRA_LIMITS.includes(w)) return { tab: "budget", field: `limit.${w}`, extra: true };
  return { tab: "budget", field: `limit.${MAIN_LIMIT}`, extra: false };
}

/**
 * Tier override form fields ("tier.<provider>.<kind>.<tier>.model" = model id or "", ".quality" / ".imageSize" = id or
 * "") into the stored shape {provider: {kind: {tier: {model, quality|imageSize}}}} (empty values dropped; tiers.mjs
 * normalises the rest: a model of another provider or a quality word the provider has not is dropped there).
 */
export function tierOverridesFromForm(data = {}) {
  const out = {};
  for (const [name, raw] of Object.entries(data)) {
    const m = /^tier\.([a-z]+)\.([a-z]+)\.([a-z]+)\.(model|quality|imageSize)$/.exec(name);
    if (!m) continue;
    const v = String(raw ?? "").trim();
    if (!v) continue;
    const [, provider, kind, tier, field] = m;
    (((out[provider] ??= {})[kind] ??= {})[tier] ??= {})[field] = v;
  }
  return out;
}

/**
 * bughunt r4: the tier fields the GM changed in the hub (form now vs. form as rendered), applied over the CURRENT stored
 * overrides. A field left as rendered keeps what is stored now, so an override another GM / tab saved meanwhile is not
 * put back to the stale rendered value. Emptied field = override removed. Returns a new object (stored is not touched).
 */
export function tierEditsOnto(stored = {}, shown = {}, now = {}) {
  const out = JSON.parse(JSON.stringify(stored && typeof stored === "object" ? stored : {}));
  const RE = /^tier\.([a-z]+)\.([a-z]+)\.([a-z]+)\.(model|quality|imageSize)$/;
  const names = new Set([...Object.keys(shown ?? {}), ...Object.keys(now ?? {})].filter((n) => RE.test(n)));
  for (const name of names) {
    const a = String(shown?.[name] ?? "").trim(), b = String(now?.[name] ?? "").trim();
    if (a === b) continue;
    const [, provider, kind, tier, field] = RE.exec(name);
    if (b) (((out[provider] ??= {})[kind] ??= {})[tier] ??= {})[field] = b;
    else if (out[provider]?.[kind]?.[tier]) delete out[provider][kind][tier][field];
  }
  return out;
}

/**
 * p2fix R-9: a limit field left empty means "no limit" (0), the same as the live line under it says; anything that is
 * not a number >= 0 is refused with the field's name instead of being saved or silently ignored.
 * @returns {{ok:true, value:number}|{ok:false}}
 */
export function cleanLimitInput(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return { ok: true, value: 0 };
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? { ok: true, value: n } : { ok: false };
}

/**
 * bugfix L-2: a limit changed elsewhere while the hub shows it. `typed` = the field now, `shown` = what the hub put in
 * it last. Returns the new field text when the GM has not touched the field (so a later Save cannot write the old value
 * back), or null to leave a field being typed in as it is.
 * @returns {string|null}
 */
export function syncedLimitText({ typed, shown, next }) {
  if (shown === undefined || shown === null || String(typed) !== String(shown)) return null;
  const n = Number(next);
  return Number.isFinite(n) && n > 0 ? String(n) : "0";
}

/** Start checklist: which of the first steps are done. */
export function startSteps({ keys = 0, monthlyCap = 0, configured = 0 } = {}) {
  return [
    { id: "keys", done: keys > 0 },
    { id: "budget", done: Number(monthlyCap) > 0 },
    { id: "types", done: configured > 0 },
    { id: "generate", done: false }
  ];
}
