// UX phase 4 (I-4): the recipe editor ("Przepisy", GM only). A list of recipes on the left, the chosen one on the right:
// name, timing (Partia / Teraz), which assets with which tier (Własne / Szkic / Dobra / Najlepsza), the module options
// columns offer (Talking Heads: key colour, depth, expression set + intensity), and the actor types it is the default
// for. Never a prompt template: the image-type config stays the "how". "Własny" mirrors the Talking Heads workshop
// settings and is changed there (only its default-for types are set here).
import { MODULE_ID } from "../constants.mjs";
import { esc } from "../ui-kit/index.mjs";
import { labelOf } from "./registry.mjs";
import { normalizeRecipe, getRecipe, CUSTOM_ID, newRecipeId } from "./recipes.mjs";
import { recipeName } from "./recipe-name.mjs";
import { fitHeight } from "../fit-window.mjs";

const { ApplicationV2, DialogV2 } = foundry.applications.api;
const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
const TIER_IDS = ["type", "draft", "good", "best"];
const clone = (o) => JSON.parse(JSON.stringify(o));
const api = () => game.modules.get(MODULE_ID)?.api;

/** Actor types of the system ("base" left out), with their labels. */
function actorTypes() {
  const types = (game.documentTypes?.Actor ?? Object.keys(game.system?.documentTypes?.Actor ?? {})).filter((t) => t !== "base");
  return types.map((t) => ({ id: t, label: CONFIG.Actor?.typeLabels?.[t] ? L(CONFIG.Actor.typeLabels[t]) : t }));
}

export class RecipesApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-recipes`,
    classes: ["aiimg-recipes"],
    tag: "div",
    window: { title: "AIIMG.Recipes.Title", icon: "fa-solid fa-book", resizable: true },
    position: { width: 820, height: 640 },
    actions: {
      pick: RecipesApp.#onPick,
      add: RecipesApp.#onAdd,
      copy: RecipesApp.#onCopy,
      remove: RecipesApp.#onRemove,
      save: RecipesApp.#onSave
    }
  };

  /** @param {{id?:string}} [o] the recipe to show first */
  static open(o = {}) {
    if (!game.user?.isGM) return null;
    const app = foundry.applications.instances.get(`${MODULE_ID}-recipes`) ?? new RecipesApp();
    if (o.id) app.pickId = o.id;
    app.render({ force: true });   // height: fitted to the recipe (layout pass)
    if (app.rendered) app.bringToFront();   // an open window comes forward; a new one opens on top anyway
    return app;
  }

  pickId = null;
  draft = null;     // the recipe being edited (a copy)
  dirty = false;
  hooks = [];

  get title() { return L("AIIMG.Recipes.Title"); }
  #store() { return api()?.recipes?.store?.() ?? { list: [], defaults: {} }; }

  async _prepareContext() {
    const store = this.#store();
    if (!this.draft || !getRecipe(store, this.draft.id) && !this.draft.isNew) {
      const r = getRecipe(store, this.pickId) ?? store.list[0] ?? null;
      this.draft = r ? clone(r) : null;
      this.dirty = false;
    }
    return { store };
  }

  async _renderHTML({ store }) {
    const div = document.createElement("div");
    div.className = "aiimg-rc";
    const list = store.list.map((r) => {
      const types = Object.entries(store.defaults).filter(([, id]) => id === r.id).map(([t]) => actorTypes().find((x) => x.id === t)?.label ?? t);
      const on = r.id === this.draft?.id;
      return `<li><button type="button" class="aiimg-rc-item${on ? " is-on" : ""}" data-action="pick" data-id="${esc(r.id)}" aria-current="${on}">
        <b>${esc(recipeName(r))}</b><small>${esc(this.#summary(r))}</small>${types.length ? `<small class="aiimg-rc-def">${esc(L("AIIMG.Recipes.DefaultFor", { types: types.join(", ") }))}</small>` : ""}</button></li>`;
    }).join("");
    div.innerHTML = `<nav class="aiimg-rc-list" aria-label="${esc(L("AIIMG.Recipes.Title"))}"><ul>${list}</ul>
        <div class="aiimg-rc-listbtns"><button type="button" data-action="add"><i class="fa-solid fa-plus" aria-hidden="true"></i> ${esc(L("AIIMG.Recipes.New"))}</button>
        ${this.draft ? `<button type="button" data-action="copy"><i class="fa-solid fa-copy" aria-hidden="true"></i> ${esc(L("AIIMG.Recipes.Copy"))}</button>` : ""}</div></nav>
      <section class="aiimg-rc-edit">${this.draft ? this.#editHTML(store) : `<p class="aiimg-rd-empty">${esc(L("AIIMG.Recipes.None"))}</p>`}</section>`;
    return div;
  }

  _replaceHTML(result, content) {
    const ed = content.querySelector(".aiimg-rc-edit");
    const top = ed?.scrollTop ?? 0;
    content.replaceChildren(result);
    const e2 = content.querySelector(".aiimg-rc-edit");
    if (e2 && top) e2.scrollTop = top;
  }

  /** One line about a recipe: its assets and tiers ("Portret: Najlepsza · Token · Wzorzec · 8 min · Pasek"). */
  #summary(r) {
    const cols = api()?.readiness?.list?.() ?? [];
    const parts = cols.filter((c) => r.assets?.[c.key]?.on).map((c) => {
      const t = r.assets[c.key].tier;
      return t && t !== "type" && c.recipe?.tiers ? `${labelOf(c, true)}: ${L(`AIIMG.GenUi.Tier.${t}`)}` : labelOf(c, true);
    });
    return [L(`AIIMG.GenUi.Mode.${r.mode === "fast" ? "fast" : "batch"}`), ...parts].join(" · ");
  }

  #editHTML(store) {
    const r = this.draft;
    const custom = r.id === CUSTOM_ID;
    const dis = custom ? " disabled" : "";
    const cols = (api()?.readiness?.list?.() ?? []).filter((c) => !c.manual && c.plan);
    const tierOpt = (sel) => TIER_IDS.map((t) => `<option value="${t}"${t === sel ? " selected" : ""}>${esc(L(`AIIMG.GenUi.Tier.${t}`))}</option>`).join("");
    const rows = cols.map((c) => {
      const a = r.assets?.[c.key] ?? { on: false, tier: "type" };
      const opts = (c.recipe?.options ?? []).map((o) => this.#optionHTML(r, c, o, dis)).join("");
      return `<tr><th scope="row"><label><input type="checkbox" name="on|${esc(c.key)}"${a.on ? " checked" : ""}${dis}> ${c.icon ? `<i class="${esc(c.icon)}" aria-hidden="true"></i> ` : ""}${esc(labelOf(c))}</label></th>
        <td>${c.recipe?.tiers ? `<select name="tier|${esc(c.key)}" aria-label="${esc(L("AIIMG.Recipes.TierOf", { what: labelOf(c) }))}"${dis || (a.on ? "" : " disabled")}>${tierOpt(a.tier)}</select>` : `<span class="aiimg-rc-na">${esc(L("AIIMG.Recipes.NoTier"))}</span>`}</td>
        <td>${opts}</td></tr>`;
    }).join("");
    // bughunt r3: a pending (unsaved) default change survives re-renders (an asset toggle re-renders the form)
    const isDef = (id) => this.defChanges?.[id] ?? store.defaults[id] === r.id;
    const types = actorTypes().map((t) => `<label><input type="checkbox" name="def|${esc(t.id)}"${isDef(t.id) ? " checked" : ""}> ${esc(t.label)}</label>`).join("");
    return `<div class="aiimg-rc-form">
      ${custom ? `<p class="notification info">${esc(L("AIIMG.Recipes.CustomNote"))}</p>` : ""}
      <div class="form-group"><label for="${this.id}-name">${esc(L("AIIMG.Recipes.Name"))}</label><div class="form-fields"><input type="text" id="${this.id}-name" name="name" value="${esc(r.name || recipeName(r))}" maxlength="60"${dis}></div></div>
      <div class="form-group"><span class="aiimg-rc-lab">${esc(L("AIIMG.GenUi.When"))}</span><div class="form-fields aiimg-rc-seg">
        ${["batch", "fast"].map((m) => `<label><input type="radio" name="mode" value="${m}"${r.mode === m ? " checked" : ""}${dis}> ${esc(L(`AIIMG.GenUi.Mode.${m}`))}</label>`).join("")}</div>
        <p class="hint">${esc(L("AIIMG.Recipes.ModeHint"))}</p></div>
      <table class="aiimg-rc-assets"><thead><tr><th scope="col">${esc(L("AIIMG.Recipes.Asset"))}</th><th scope="col">${esc(L("AIIMG.Recipes.Tier"))}</th><th scope="col">${esc(L("AIIMG.Recipes.Options"))}</th></tr></thead><tbody>${rows}</tbody></table>
      <p class="hint">${esc(L("AIIMG.Recipes.TierHint"))}</p>
      <fieldset class="aiimg-rc-types"><legend>${esc(L("AIIMG.Recipes.DefaultForLegend"))}</legend>${types || `<span class="hint">${esc(L("AIIMG.Recipes.NoTypes"))}</span>`}</fieldset>
    </div>
    <footer class="aiimg-rc-foot">
      ${custom ? "" : `<button type="button" data-action="remove"><i class="fa-solid fa-trash" aria-hidden="true"></i> ${esc(L("AIIMG.Recipes.Remove"))}</button>`}
      <span class="aiimg-rc-dirty" aria-live="polite">${this.dirty ? esc(L("AIIMG.Recipes.Unsaved")) : ""}</span>
      <button type="button" class="aiimg-rd-go" data-action="save"${this.dirty ? "" : " disabled"}><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> ${esc(L("AIIMG.Recipes.Save"))}</button>
    </footer>`;
  }

  /** A module option of a column: a select, or a levels grid (per item 0 = off, 1..3). */
  #optionHTML(r, c, o, dis) {
    const val = r.options?.[c.module]?.[o.key];
    const name = `opt|${c.module}|${o.key}`;
    const label = typeof o.label === "function" ? o.label() : String(o.label ?? o.key);
    if (o.type === "select") {
      const choices = (typeof o.choices === "function" ? o.choices() : o.choices) ?? [];
      const cur = val ?? o.default;
      return `<label class="aiimg-rc-opt">${esc(label)} <select name="${esc(name)}"${dis}>${choices.map((ch) => `<option value="${esc(ch.value)}"${String(ch.value) === String(cur) ? " selected" : ""}>${esc(ch.label)}</option>`).join("")}</select></label>`;
    }
    const items = (typeof o.items === "function" ? o.items() : o.items) ?? [];
    const levels = val && typeof val === "object" ? val : (o.default ?? {});
    const max = Number(o.max) || 3;
    const cells = items.map((it) => {
      const v = Number(levels[it.key] ?? 0);
      const opts = Array.from({ length: max + 1 }, (_, i) => `<option value="${i}"${i === v ? " selected" : ""}>${i === 0 ? esc(L("AIIMG.Recipes.LevelOff")) : i}</option>`).join("");
      return `<label class="aiimg-rc-level">${esc(it.label)} <select name="${esc(`${name}|${it.key}`)}"${dis}>${opts}</select></label>`;
    }).join("");
    return `<fieldset class="aiimg-rc-levels"><legend>${esc(label)}</legend>${cells}</fieldset>`;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // layout pass: as tall as the recipe (or the list) needs on open, up to the screen; later renders only grow it
    fitHeight(this, { scrollers: [".aiimg-rc-edit", ".aiimg-rc-list ul"], min: 360, growOnly: !options.isFirstRender, force: options.isFirstRender });
    if (!options.isFirstRender) return;
    this.element.addEventListener("change", (ev) => this.#onChange(ev));
    this.element.addEventListener("input", (ev) => { if (ev.target.name === "name" && this.draft) { this.draft.name = ev.target.value; this.#markDirty(); } });
    this.hooks.push(["moinensAiGen.recipesUpdate", Hooks.on("moinensAiGen.recipesUpdate", () => { if (!this.dirty) { this.draft = null; this.render(); } })]);
  }

  _onClose(o) {
    for (const [n, id] of this.hooks) Hooks.off(n, id);
    this.hooks = [];
    super._onClose?.(o);
  }

  /** Closing with unsaved changes asks first. */
  async close(options = {}) {
    if (this.dirty && !options.force) {
      const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Recipes.Title") }, content: `<p>${esc(L("AIIMG.Recipes.Discard"))}</p>`, rejectClose: false, modal: true });
      if (!ok) return this;
      this.dirty = false;
    }
    return super.close(options);
  }

  #markDirty() {
    this.dirty = true;
    const b = this.element?.querySelector("[data-action=save]");
    if (b) b.disabled = false;
    const d = this.element?.querySelector(".aiimg-rc-dirty");
    if (d) d.textContent = L("AIIMG.Recipes.Unsaved");
  }

  #onChange(ev) {
    const t = ev.target, r = this.draft;
    if (!r || !t.name) return;
    const [kind, a, b, c] = t.name.split("|");
    if (kind === "mode") r.mode = t.value === "fast" ? "fast" : "batch";
    else if (kind === "on") { (r.assets[a] ??= { on: false, tier: "type" }).on = t.checked; this.#markDirty(); return this.render(); }
    else if (kind === "tier") (r.assets[a] ??= { on: true, tier: "type" }).tier = TIER_IDS.includes(t.value) ? t.value : "type";
    else if (kind === "opt") {
      const o = ((r.options ??= {})[a] ??= {});
      if (c) (o[b] = o[b] && typeof o[b] === "object" ? o[b] : {})[c] = Number(t.value) || 0;
      else o[b] = t.value;
    } else if (kind === "def") { this.defChanges = { ...(this.defChanges ?? {}), [a]: t.checked }; }
    else if (kind !== "name") return;
    this.#markDirty();
  }

  async #confirmLeave() {
    if (!this.dirty) return true;
    const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Recipes.Title") }, content: `<p>${esc(L("AIIMG.Recipes.Discard"))}</p>`, rejectClose: false, modal: true });
    if (ok) { this.dirty = false; this.defChanges = null; }
    return ok;
  }

  static async #onPick(_e, t) {
    if (t.dataset.id === this.draft?.id || !(await this.#confirmLeave())) return;
    this.pickId = t.dataset.id;
    this.draft = null;
    this.render();
  }

  static async #onAdd() {
    if (!(await this.#confirmLeave())) return;
    const store = this.#store();
    const id = newRecipeId(store, "recipe");
    this.draft = { id, name: L("AIIMG.Recipes.NewName"), mode: "batch", assets: { portrait: { on: true, tier: "good" }, token: { on: true, tier: "good" } }, options: {}, isNew: true };
    this.pickId = id;
    this.dirty = true;
    this.render();
  }

  static async #onCopy() {
    if (!this.draft || !(await this.#confirmLeave())) return;
    const store = this.#store();
    const base = clone(this.draft);
    const id = newRecipeId(store, base.starter ?? base.id);
    this.draft = { ...base, id, name: L("AIIMG.Recipes.CopyName", { name: recipeName(base) }), isNew: true };
    delete this.draft.starter;
    this.pickId = id;
    this.dirty = true;
    this.render();
  }

  static async #onRemove() {
    const r = this.draft;
    if (!r || r.id === CUSTOM_ID) return;
    const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Recipes.Remove") }, content: `<p>${esc(L("AIIMG.Recipes.RemoveText", { name: recipeName(r) }))}</p>`, rejectClose: false, modal: true });
    if (!ok) return;
    if (!r.isNew) await api().recipes.remove(r.id);
    this.dirty = false; this.draft = null; this.pickId = null; this.defChanges = null;
    this.render();
  }

  static async #onSave() {
    const r = this.draft;
    if (!r) return;
    const rec = r.id === CUSTOM_ID ? getRecipe(this.#store(), CUSTOM_ID) : normalizeRecipe({ ...r, name: String(r.name ?? "").trim() === recipeName({ ...r, name: "" }) ? "" : r.name });
    try {
      if (rec && r.id !== CUSTOM_ID) await api().recipes.save(rec);
      for (const [type, on] of Object.entries(this.defChanges ?? {})) {
        const cur = this.#store().defaults[type];
        if (on) await api().recipes.setDefault(type, r.id);
        else if (cur === r.id) await api().recipes.setDefault(type, "");
      }
      this.dirty = false; this.defChanges = null; this.pickId = r.id; this.draft = null;
      ui.notifications.info(L("AIIMG.Recipes.Saved", { name: recipeName(rec ?? r) }));
      this.render();
    } catch (e) {
      console.error(`${MODULE_ID} | recipes`, e);
      ui.notifications.error(String(e?.message ?? e));
    }
  }
}
