// Token parallax: the scene switch and the token override in the config windows (C7, 2026-11-30: split out of
// token-parallax.mjs). The scene box's live preview (this client only) is kept here; token-parallax.mjs reads it through
// preview() and passes in what the "now" line and the preview need.
import { MODULE_ID } from "../constants.mjs";
import { sceneFieldPlace, sceneNowKey, cleanLean, LEAN_FLAG, LEAN_HEIGHT_FLAG, LEAN_HEIGHT_DEFAULT, LEAN_HEIGHT_RANGE } from "./token-core.mjs";
import { FLAG, tokenMode, mirrorGmOn } from "./token-flags.mjs";
import { coinTokenFields } from "./token-coin.mjs";

/**
 * deps = { sceneOn(scene), worldOn(), slow(), reducedMotion(), refreshTokens() } from token-parallax.mjs.
 * -> { preview(), addSceneTab(), setScenePreview(scene, on), sceneConfigField(app, html), tokenConfigField(app, html) }
 */
export function createConfigForms({ sceneOn, worldOn, slow, reducedMotion, refreshTokens }) {
  /** The unsaved scene switch of an open scene configuration, shown on this client only (live preview): {id, on} or null. */
  let scenePreview = null;

  // ------------------------------------------------------------------ config forms (scene switch, token override)

  function rootOf(html, app) {
    const el = html instanceof HTMLElement ? html : html?.[0] ?? app?.element;
    return el instanceof HTMLElement ? el : el?.[0] ?? null;
  }

  function formGroup(labelText, hintText, input) {
    const g = document.createElement("div");
    g.className = "form-group aiimg-token-parallax";
    const l = document.createElement("label");
    l.textContent = labelText;
    const f = document.createElement("div");
    f.className = "form-fields";
    f.append(input);
    g.append(l, f);
    if (hintText) { const p = document.createElement("p"); p.className = "hint"; p.textContent = hintText; g.append(p); }
    return g;
  }

  // The scene switch lives with the other depth / parallax switches of a scene (dev/scene-config-notes.md): in
  // moinens-map-parallax's own "Parallax" tab when that module is active, else in this module's own scene tab (a real v14
  // tab: SceneConfig.TABS + PARTS, an empty part this hook fills), else at the end of the first tab. The box is named
  // flags.<module>.tokenParallax inside the window's form, so the window's own Save writes it. Ticking it shows the result at
  // once on this client only (live preview: scenePreview + refreshTokens); closing without saving puts the saved value back.
  const SCENE_TAB = "aigen-tokens";
  const HOST_MODULE = "moinens-map-parallax";
  const HOST_TAB = "mmpx";
  let ownSceneTab = false;

  /** init: our own scene tab, only when the host module (with its Parallax tab) is not active. */
  function addSceneTab() {
    if (game.modules?.get?.(HOST_MODULE)?.active) return;
    const SC = foundry.applications?.sheets?.SceneConfig;
    if (!SC?.TABS?.sheet?.tabs || !SC.PARTS) return;
    const tabs = SC.TABS.sheet.tabs;
    if (!tabs.some((t) => t.id === SCENE_TAB)) tabs.push({ id: SCENE_TAB, icon: "fa-solid fa-layer-group", label: "AIIMG.TokenParallax.Scene.Tab" });
    if (!(SCENE_TAB in SC.PARTS)) {
      // the part list is ordered: the footer stays last (delete + re-add moves it behind our part, same object)
      const footer = SC.PARTS.footer;
      if (footer) delete SC.PARTS.footer;
      SC.PARTS[SCENE_TAB] = { template: `modules/${MODULE_ID}/templates/scene-tab.hbs`, scrollable: [""] };
      if (footer) SC.PARTS.footer = footer;
    }
    ownSceneTab = true;
  }

  /** Live preview of the scene box (this client only, nothing written); null = the saved value again. */
  function setScenePreview(scene, on) {
    const before = sceneOn(scene);
    scenePreview = on === null || on === undefined ? (scenePreview?.id === scene?.id ? null : scenePreview) : { id: scene.id, on: !!on };
    if (scene && scene === canvas?.scene && sceneOn(scene) !== before) refreshTokens();
  }

  function sceneConfigField(app, html) {
    const root = rootOf(html, app);
    const doc = app?.document;
    if (!root || doc?.documentName !== "Scene") return;
    if (!game.user.isGM) {
      // players who own a scene see no empty tab of ours
      root.querySelector(`nav [data-tab="${SCENE_TAB}"]`)?.remove();
      root.querySelector(`.tab[data-tab="${SCENE_TAB}"]`)?.remove();
      return;
    }
    const own = root.querySelector(`.tab[data-tab="${SCENE_TAB}"]`);
    const host = root.querySelector(`.tab[data-tab="${HOST_TAB}"]`);
    // the host fills its tab in its own render hook: ours goes after it (after all render hooks of this render)
    queueMicrotask(() => {
      try { fillSceneField(root, doc, { host, own }); } catch (e) { console.warn(`${MODULE_ID} | token parallax: scene config`, e); }
    });
  }

  function fillSceneField(root, doc, { host, own }) {
    if (root.querySelector(".aiimg-token-parallax")) return;   // a partial re-render that left our field in place
    const place = sceneFieldPlace({ hostTab: !!host?.isConnected, ownTab: !!own?.isConnected });
    const tab = place === "host" ? host : place === "own" ? own
      : root.querySelector('[data-application-part="basics"]') ?? root.querySelector('.tab[data-tab="basics"]') ?? root.querySelector("form .tab") ?? root.querySelector("form");
    if (!tab) return;
    const L = (k) => game.i18n.localize(`AIIMG.TokenParallax.Scene.${k}`);
    const saved = !!doc.getFlag(MODULE_ID, FLAG);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.name = `flags.${MODULE_ID}.${FLAG}`;
    input.checked = saved;
    const box = document.createElement("fieldset");
    box.className = "aiimg-token-parallax aiimg-scene-tokens";
    const legend = document.createElement("legend");
    legend.textContent = L("Legend");
    const intro = document.createElement("p");
    intro.className = "hint";
    intro.textContent = L("Intro");
    const now = document.createElement("p");
    now.className = "hint aiimg-scene-now";
    const group = formGroup(L("Label"), L("Hint"), input);
    group.classList.remove("aiimg-token-parallax");
    box.append(legend, ...(place === "host" ? [] : [intro]), group, now);
    // the "now" line: why nothing shows on this computer, else what the (unsaved) box gives here
    const showNow = () => {
      const key = sceneNowKey({ world: worldOn(), slow: slow(), reducedMotion: reducedMotion(), on: input.checked, onCanvas: doc === canvas?.scene });
      now.textContent = L(`Now.${key}`) + (input.checked !== saved ? ` ${L("Now.Unsaved")}` : "");
      now.classList.toggle("aiimg-scene-now-warn", ["World", "Slow", "Reduced"].includes(key));
    };
    input.addEventListener("change", () => {
      showNow();
      setScenePreview(doc, input.checked === saved ? null : input.checked);
    });
    setScenePreview(doc, null);   // drawn from the saved scene: drop a preview of an earlier drawing
    showNow();
    tab.append(box);
  }

  function tokenConfigField(app, html) {
    if (!game.user.isGM) return;
    const root = rootOf(html, app);
    const doc = app?.document ?? app?.token;
    if (!root || !doc || root.querySelector(".aiimg-token-parallax")) return;
    const tab = root.querySelector('.tab[data-tab="appearance"]');
    if (!tab) return;
    const sel = document.createElement("select");
    sel.name = `flags.${MODULE_ID}.${FLAG}`;
    const cur = tokenMode(doc);
    for (const [v, k] of [["", "Inherit"], ["on", "On"], ["off", "Off"]]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = game.i18n.localize(`AIIMG.TokenParallax.Token.${k}`);
      if (v === cur) o.selected = true;
      sel.append(o);
    }
    tab.append(formGroup(game.i18n.localize("AIIMG.TokenParallax.Token.Label"), game.i18n.localize("AIIMG.TokenParallax.Token.Hint"), sel));
    tab.append(...leanFields(doc));
    // thick tokens: the side's colour and shape of this token (token-coin.mjs, own flag paths)
    try { tab.append(...coinTokenFields(doc, formGroup)); } catch (e) { console.warn(`${MODULE_ID} | thick tokens: token config`, e); }
    // W6-U: saving the form as a GM confirms "on" in the scene's GM-only list (also for an unchanged, older plain "on")
    const form = root.tagName === "FORM" ? root : root.querySelector("form");
    // The AppV2 <form> survives re-renders: one listener per form, reading the select that is in the form at submit time
    // (a listener per render would also fire with the detached, stale selects of earlier renders).
    if (form && doc.parent?.documentName === "Scene" && !form.dataset.aiimgPlxSubmit) {
      form.dataset.aiimgPlxSubmit = "1";
      form.addEventListener("submit", () => {
        const cur = form.querySelector(`select[name="flags.${MODULE_ID}.${FLAG}"]`);
        if (cur) mirrorGmOn(doc, cur.value).catch((e) => console.warn(`${MODULE_ID} | token parallax`, e));
      });
    }
  }

  /** 2026-12-09: the token's lean (token-core LEAN_*): like the map / own drive, and its height. Named flags.<module>.* inside
   *  the window's form, so its own Save writes them (on a prototype token: every new token of the actor takes them). */
  function leanFields(doc) {
    const L = (k) => game.i18n.localize(`AIIMG.TokenParallax.Lean.${k}`);
    const cur = cleanLean(doc?.flags?.[MODULE_ID]);
    const sel = document.createElement("select");
    sel.name = `flags.${MODULE_ID}.${LEAN_FLAG}`;
    for (const [v, k] of [["", "Auto"], ["map", "Map"], ["own", "Own"]]) {
      const o = document.createElement("option");
      o.value = v;
      o.textContent = L(k);
      if (v === cur.mode) o.selected = true;
      sel.append(o);
    }
    const [min, max, step] = LEAN_HEIGHT_RANGE;
    const h = Object.assign(document.createElement("input"), { type: "number", name: `flags.${MODULE_ID}.${LEAN_HEIGHT_FLAG}`, min, max, step, placeholder: String(LEAN_HEIGHT_DEFAULT) });
    const raw = doc?.flags?.[MODULE_ID]?.[LEAN_HEIGHT_FLAG];
    if (raw !== null && raw !== undefined && raw !== "") h.value = String(cur.height);
    return [formGroup(L("Label"), L("Hint"), sel), formGroup(L("HeightLabel"), L("HeightHint"), h)];
  }

  /** 2026-12-09: the prototype token's configuration gets the lean fields only (the token's mode stays a placed token's). */
  function prototypeConfigField(app, html) {
    if (!game.user.isGM) return;
    const root = rootOf(html, app);
    const doc = app?.token;
    if (!root || !doc || root.querySelector(".aiimg-token-parallax")) return;
    const tab = root.querySelector('.tab[data-tab="appearance"]');
    if (tab) tab.append(...leanFields(doc));
  }

  return { preview: () => scenePreview, addSceneTab, setScenePreview, sceneConfigField, tokenConfigField, prototypeConfigField };
}
