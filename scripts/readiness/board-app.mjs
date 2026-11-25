// UX phase 4 (I-3): the "Gotowość" board (GM only). Actors x assets in one view, filled from the selected tokens, a
// folder, the actors on chosen scenes, or the combat. A cell shows its state with an icon AND a word (gen kit pill),
// clicking it opens the owner's editor at that slot; its checkbox selects it. The selection becomes a plan (plan.mjs),
// ordered by dependencies, with one total and range; ONE button fills what can start now. The board never edits an
// asset itself: owners plan and run their own columns (registry.mjs).
//
// Part 1 (this file): "Uzupełnij braki" runs only the specs whose deps are already there (stage 1) through the owners'
// existing flows and says which cells wait for an earlier stage. Part 2 (I-5) chains the later stages automatically
// from the same plan object (see plan.mjs for the JobSpec / plan shape).
import { MODULE_ID } from "../constants.mjs";
import { statusPillHTML, costChipHTML, moneyMeterHTML, plural, esc } from "../ui-kit/index.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import { fmtMoney } from "../gen-rules.mjs";
import { KIT_OF, GAP_STATES, cellStatus, labelOf } from "./registry.mjs";
import { cleanSpec, orderPlan, cellKey, splitCell, gapCells, rangeCells, toggleCells, selectable, priceRange } from "./plan.mjs";
import { recipeFor, getRecipe, wants } from "./recipes.mjs";
import { collapseRows, sortRows, sheetDescription } from "./rows.mjs";
import { descriptionOf, saveDescription } from "./descriptions.mjs";
import { recipeName } from "./recipe-name.mjs";

const { ApplicationV2, DialogV2 } = foundry.applications.api;
const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
const PREFS_KEY = `${MODULE_ID}.readiness`;
const loadPrefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; } };
const savePrefs = (p) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...p })); } catch { /* storage unavailable */ } };
const SOURCES = ["selected", "folder", "scenes", "combat"];
const money = (v) => fmtMoney(v);

export class ReadinessApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-readiness`,
    classes: ["aiimg-readiness"],
    tag: "div",
    window: { title: "AIIMG.Ready.Title", icon: "fa-solid fa-table-cells", resizable: true },
    position: { width: 1180, height: 700 },
    actions: {
      source: ReadinessApp.#onSource,
      openCell: ReadinessApp.#onOpenCell,
      selectColumn: ReadinessApp.#onSelectColumn,
      selectGaps: ReadinessApp.#onSelectGaps,
      clearSel: ReadinessApp.#onClear,
      togglePlan: ReadinessApp.#onTogglePlan,
      fill: ReadinessApp.#onFill,
      sheetDesc: ReadinessApp.#onSheetDesc,
      openSheet: async (_e, t) => { const a = await fromUuid(t.dataset.uuid).catch(() => null); a?.sheet?.render(true); },
      recipes: () => import("./recipes-app.mjs").then((m) => m.RecipesApp.open()),
      refresh: ReadinessApp.#onRefresh
    }
  };

  /** @param {{source?:string, folder?:string, scenes?:string[]}} [o] */
  static open(o = {}) {
    if (!game.user?.isGM) { ui.notifications.warn(L("AIIMG.Ready.GMOnly")); return null; }
    const app = foundry.applications.instances.get(`${MODULE_ID}-readiness`) ?? new ReadinessApp();
    if (SOURCES.includes(o.source)) app.source = o.source;
    if (o.folder) app.folderId = o.folder;
    if (Array.isArray(o.scenes)) app.sceneIds = o.scenes;
    app.render({ force: true, position: { width: Math.min(1320, window.innerWidth - 40), height: Math.min(720, window.innerHeight - 50) } });
    if (app.rendered) app.bringToFront();   // an open window comes forward; a new one opens on top anyway
    return app;
  }

  constructor(options = {}) {
    super(options);
    const p = loadPrefs();
    this.source = SOURCES.includes(p.source) ? p.source : "scenes";
    this.folderId = p.folder ?? "";
    this.sceneIds = Array.isArray(p.scenes) ? p.scenes : [];
    this.recipeId = p.recipe ?? "auto";
    this.selected = new Set();
    this.anchorCell = null;
    this.planOpen = false;
    this.rows = [];
    this.statuses = new Map();   // actorUuid -> Map(column -> status)
    this.plan = null;            // orderPlan() of the selection
    this.planEmpty = [];         // selected cells whose column has nothing to do under the recipe
    this.planErrors = [];
    this.descDraft = new Map();  // actorUuid -> typed description (saved on change)
    this.busy = false;
    this.result = null;          // the last fill: {sent, failed: [{label, error}], waiting}
    this.hooks = [];
    this.dirty = true;
    this.#planSeq = 0;
  }

  #planSeq;
  #refreshTimer = null;

  get title() { return L("AIIMG.Ready.Title"); }

  /** The registry's columns (ai-gen + every module that registered). */
  #columns() { return game.modules.get(MODULE_ID)?.api?.readiness?.list?.() ?? []; }
  #store() { return game.modules.get(MODULE_ID)?.api?.recipes?.store?.() ?? null; }

  // ---------------------------------------------------------------------------------------------- rows

  #items() {
    const fromTokens = (docs) => docs.filter((d) => d?.actorId).map((d) => ({ actorId: d.actorId, actorLink: !!d.actorLink, tokenId: d.id }));
    if (this.source === "selected") return fromTokens((canvas?.tokens?.controlled ?? []).map((t) => t.document));
    if (this.source === "combat") return fromTokens((game.combat?.combatants?.contents ?? []).map((c) => c.token).filter(Boolean));
    if (this.source === "folder") {
      const f = game.folders.get(this.folderId);
      if (!f || f.type !== "Actor") return [];
      const all = [];
      const walk = (folder, depth = 0) => {
        for (const a of folder.contents ?? []) all.push({ actorId: a.id });
        if (depth < 4) for (const c of folder.children ?? []) walk(c.folder ?? c, depth + 1);
      };
      walk(f);
      return all;
    }
    const ids = this.sceneIds.length ? this.sceneIds : [canvas?.scene?.id].filter(Boolean);
    return fromTokens(ids.flatMap((id) => game.scenes.get(id)?.tokens?.contents ?? []));
  }

  #buildRows() {
    const store = this.#store();
    const fixed = this.recipeId !== "auto" ? getRecipe(store, this.recipeId) : null;
    const rows = [];
    for (const r of collapseRows(this.#items())) {
      const a = game.actors.get(r.actorId);
      if (!a) continue;
      rows.push({ actorUuid: a.uuid, actorId: a.id, name: a.name, img: a.img, type: a.type, tokens: r.tokens, unlinked: r.unlinked,
        recipe: fixed ?? recipeFor(store, a.type) });
    }
    this.rows = sortRows(rows, game.i18n.lang);
    const live = new Set(this.rows.map((r) => r.actorUuid));
    for (const k of [...this.selected]) if (!live.has(splitCell(k).actorUuid)) this.selected.delete(k);
  }

  async #computeStatuses() {
    const cols = this.#columns();
    await Promise.all(this.rows.map(async (r) => {
      const actor = game.actors.get(r.actorId);
      const m = new Map();
      await Promise.all(cols.map(async (c) => m.set(c.key, actor ? await cellStatus(c, actor) : { state: "error", detail: "", title: "", at: 0 })));
      this.statuses.set(r.actorUuid, m);
    }));
  }

  #state(uuid, col) { return this.statuses.get(uuid)?.get(col)?.state; }

  /** The description a portrait / token run would use for a row: typed here, else the remembered one. */
  #descFor(actor) { return String(this.descDraft.get(actor.uuid) ?? descriptionOf(actor.uuid)).trim(); }

  // ---------------------------------------------------------------------------------------------- plan

  async #computePlan() {
    const seq = ++this.#planSeq;
    const cols = new Map(this.#columns().map((c) => [c.key, c]));
    const specs = [], empty = [], errors = [];
    await Promise.all([...this.selected].map(async (k) => {
      const { actorUuid, column } = splitCell(k);
      const entry = cols.get(column);
      const row = this.rows.find((r) => r.actorUuid === actorUuid);
      const actor = row ? game.actors.get(row.actorId) : null;
      if (!entry?.plan || !actor) return;
      if (!GAP_STATES.includes(this.#state(actorUuid, column))) return;   // became ready / running since it was selected
      try {
        const out = await entry.plan(actor, row.recipe, { description: (a) => this.#descFor(a) });
        const list = (Array.isArray(out) ? out : []).map((raw) => cleanSpec(raw, { column, module: entry.module, actorUuid, actorName: actor.name })).filter(Boolean);
        if (!list.length) empty.push(k);
        specs.push(...list);
      } catch (e) {
        console.warn(`${MODULE_ID} | readiness plan ${column}`, e);
        errors.push({ key: k, error: String(e?.message ?? e) });
      }
    }));
    if (seq !== this.#planSeq) return;
    this.plan = specs.length ? orderPlan(specs, (u, c) => this.#state(u, c)) : null;
    const pos = [...cols.keys()];   // a stage lists its columns in the board's order
    for (const st of this.plan?.stages ?? []) st.columns.sort((a, b) => pos.indexOf(a) - pos.indexOf(b));
    this.planEmpty = empty;
    this.planErrors = errors;
  }

  // ---------------------------------------------------------------------------------------------- render

  async _prepareContext() {
    this.#buildRows();
    // statuses are read again only after a change somewhere (hooks, source); a click on a checkbox only re-plans
    if (this.dirty || this.rows.some((r) => !this.statuses.has(r.actorUuid))) { this.dirty = false; await this.#computeStatuses(); }
    await this.#computePlan();
    return {};
  }

  async _renderHTML() {
    const cols = this.#columns();
    const div = document.createElement("div");
    div.className = "aiimg-rd";
    div.innerHTML = `${this.#headHTML()}
      <div class="aiimg-rd-main">${this.planOpen ? this.#planHTML(cols) : this.#gridHTML(cols)}</div>
      ${this.#footHTML(cols)}`;
    return div;
  }

  _replaceHTML(result, content) {
    const grid = content.querySelector(".aiimg-rd-grid");
    const scroll = grid ? { top: grid.scrollTop, left: grid.scrollLeft } : null;
    const f = content.ownerDocument.activeElement;
    const focus = content.contains(f) ? (f.dataset.focus ?? null) : null;
    content.replaceChildren(result);
    const g2 = content.querySelector(".aiimg-rd-grid");
    if (g2 && scroll) { g2.scrollTop = scroll.top; g2.scrollLeft = scroll.left; }
    if (focus) content.querySelector(`[data-focus="${CSS.escape(focus)}"]`)?.focus({ preventScroll: true });
  }

  #headHTML() {
    const seg = SOURCES.map((s) => `<button type="button" class="aiimg-rd-seg${this.source === s ? " is-on" : ""}" data-action="source" data-source="${s}" aria-pressed="${this.source === s}" data-focus="src-${s}">${esc(L(`AIIMG.Ready.Source.${s}`))}</button>`).join("");
    let sub = "";
    if (this.source === "folder") {
      const folders = game.folders.filter((f) => f.type === "Actor").sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
      sub = `<select name="folder" aria-label="${esc(L("AIIMG.Ready.Source.folder"))}"><option value="">${esc(L("AIIMG.Ready.PickFolder"))}</option>${folders.map((f) => `<option value="${f.id}"${f.id === this.folderId ? " selected" : ""}>${esc(f.name)}</option>`).join("")}</select>`;
    } else if (this.source === "scenes") {
      const ids = this.sceneIds.length ? this.sceneIds : [canvas?.scene?.id].filter(Boolean);
      const names = ids.map((id) => game.scenes.get(id)?.name).filter(Boolean);
      sub = `<details class="aiimg-rd-scenes"${this.keepScenesOpen ? " open" : ""}><summary>${esc(names.length ? names.join(", ") : L("AIIMG.Ready.PickScenes"))}</summary><div class="aiimg-rd-scene-list">
        ${game.scenes.contents.map((s) => `<label><input type="checkbox" name="scene" value="${s.id}"${ids.includes(s.id) ? " checked" : ""}> ${esc(s.name)}</label>`).join("")}</div></details>`;
    } else if (this.source === "selected") {
      sub = `<span class="aiimg-rd-hint">${esc(L("AIIMG.Ready.SelectedHint"))}</span>`;
    } else if (!game.combat) {
      sub = `<span class="aiimg-rd-hint">${esc(L("AIIMG.Ready.NoCombat"))}</span>`;
    }
    const store = this.#store();
    const recipes = store?.list ?? [];
    const recipeSel = `<select name="recipe" aria-label="${esc(L("AIIMG.Ready.Recipe"))}">
      <option value="auto"${this.recipeId === "auto" ? " selected" : ""}>${esc(L("AIIMG.Ready.RecipeAuto"))}</option>
      ${recipes.map((r) => `<option value="${esc(r.id)}"${r.id === this.recipeId ? " selected" : ""}>${esc(recipeName(r))}</option>`).join("")}</select>`;
    return `<header class="aiimg-rd-head">
      <div class="aiimg-rd-src" role="group" aria-label="${esc(L("AIIMG.Ready.SourceLabel"))}"><span class="aiimg-rd-label">${esc(L("AIIMG.Ready.SourceLabel"))}</span>${seg}${sub}</div>
      <div class="aiimg-rd-recipe"><span class="aiimg-rd-label">${esc(L("AIIMG.Ready.Recipe"))}</span>${recipeSel}
        <button type="button" class="aiimg-rd-small" data-action="recipes" data-focus="recipes"><i class="fa-solid fa-book" aria-hidden="true"></i> ${esc(L("AIIMG.Ready.EditRecipes"))}</button></div>
    </header>`;
  }

  #gridHTML(cols) {
    if (!this.rows.length) {
      const why = this.source === "selected" ? "AIIMG.Ready.Empty.selected" : this.source === "combat" ? "AIIMG.Ready.Empty.combat"
        : this.source === "folder" ? "AIIMG.Ready.Empty.folder" : "AIIMG.Ready.Empty.scenes";
      return `<p class="aiimg-rd-empty">${esc(L(why))}</p>`;
    }
    const head = cols.map((c) => {
      const tip = `${labelOf(c)} · ${L(c.manual ? "AIIMG.Ready.ManualCol" : "AIIMG.Ready.SelectColumn")}`;
      return `<th scope="col" class="aiimg-rd-colhead${c.manual ? " is-manual" : ""}">${c.manual
        ? `<span data-tooltip="${esc(tip)}">${c.icon ? `<i class="${esc(c.icon)}" aria-hidden="true"></i>` : ""}<span>${esc(labelOf(c, true))}</span></span>`
        : `<button type="button" data-action="selectColumn" data-col="${esc(c.key)}" data-tooltip="${esc(tip)}" data-focus="col-${esc(c.key)}">${c.icon ? `<i class="${esc(c.icon)}" aria-hidden="true"></i>` : ""}<span>${esc(labelOf(c, true))}</span></button>`}</th>`;
    }).join("");
    const body = this.rows.map((r) => this.#rowHTML(r, cols)).join("");
    return `<div class="aiimg-rd-grid" tabindex="-1"><table class="aiimg-rd-table">
      <thead><tr><th scope="col" class="aiimg-rd-corner">${esc(L("AIIMG.Ready.Character"))} <small>(${this.rows.length})</small></th>${head}</tr></thead>
      <tbody>${body}</tbody></table></div>`;
  }

  #rowHTML(r, cols) {
    const sts = this.statuses.get(r.actorUuid) ?? new Map();
    const gapKeys = cols.filter((c) => selectable(c, sts.get(c.key)?.state) && GAP_STATES.includes(sts.get(c.key)?.state)).map((c) => cellKey(r.actorUuid, c.key));
    const rowSel = gapKeys.length && gapKeys.every((k) => this.selected.has(k));
    const count = r.tokens > 1 ? ` <span class="aiimg-rd-count" data-tooltip="${esc(L("AIIMG.Ready.TokensTip", { n: r.tokens }))}">×${r.tokens}</span>` : "";
    const recipeLine = this.recipeId === "auto" && r.recipe ? `<small class="aiimg-rd-rrecipe">${esc(recipeName(r.recipe))}</small>` : "";
    const needDesc = this.#needsDescription(r);
    const desc = needDesc ? this.#descHTML(r) : "";
    const cells = cols.map((c) => this.#cellHTML(r, c, sts.get(c.key))).join("");
    return `<tr data-uuid="${esc(r.actorUuid)}">
      <th scope="row" class="aiimg-rd-rowhead">
        <div class="aiimg-rd-who">
          <input type="checkbox" class="aiimg-rd-rowsel" data-row="${esc(r.actorUuid)}"${rowSel ? " checked" : ""}${gapKeys.length ? "" : " disabled"} aria-label="${esc(L("AIIMG.Ready.SelectRow", { name: r.name }))}" data-tooltip="${esc(L("AIIMG.Ready.SelectRow", { name: r.name }))}" data-focus="row-${esc(r.actorUuid)}">
          <img src="${esc(r.img)}" alt="" loading="lazy">
          <span class="aiimg-rd-name"><button type="button" class="aiimg-rd-link" data-action="openSheet" data-uuid="${esc(r.actorUuid)}" data-focus="sheet-${esc(r.actorUuid)}">${esc(r.name)}</button>${count}${recipeLine}</span>
        </div>${desc}
      </th>${cells}</tr>`;
  }

  /** A selected portrait / token cell of this row whose plan needs a description that is not there yet. */
  #needsDescription(r) {
    return !!this.plan?.jobs.some((j) => j.actorUuid === r.actorUuid && j.needs === "description")
      || (this.descDraft.has(r.actorUuid) && [...this.selected].some((k) => k.startsWith(`${r.actorUuid}|`)));
  }

  #descHTML(r) {
    const a = game.actors.get(r.actorId);
    const sheet = a ? sheetDescription(a.system ?? {}) : { text: "" };
    const val = this.descDraft.get(r.actorUuid) ?? descriptionOf(r.actorUuid);
    return `<div class="aiimg-rd-desc">
      <input type="text" name="desc" data-uuid="${esc(r.actorUuid)}" value="${esc(val)}" placeholder="${esc(L("AIIMG.Ready.DescPlaceholder"))}" aria-label="${esc(L("AIIMG.Ready.DescLabel", { name: r.name }))}" data-focus="desc-${esc(r.actorUuid)}">
      ${sheet.text ? `<button type="button" class="aiimg-rd-small" data-action="sheetDesc" data-uuid="${esc(r.actorUuid)}" data-tooltip="${esc(sheet.text.slice(0, 240))}" data-focus="sheetdesc-${esc(r.actorUuid)}">${esc(L("AIIMG.Ready.FromSheet"))}</button>` : ""}
    </div>`;
  }

  #cellHTML(r, c, st) {
    const state = st?.state ?? "error";
    const key = cellKey(r.actorUuid, c.key);
    const word = c.manual && state === "missing" ? L("AIIMG.Ready.State.manual") : L(`AIIMG.Ready.State.${state}`);
    const shown = st?.detail || word;
    const sel = this.selected.has(key);
    const can = selectable(c, state);
    const tip = [`${labelOf(c)}: ${word}${st?.detail && st.detail !== word ? ` (${st.detail})` : ""}`, st?.title, L(c.manual ? "AIIMG.Ready.ClickManual" : "AIIMG.Ready.ClickOpen")].filter(Boolean).join(" · ");
    const pill = statusPillHTML(KIT_OF[state] ?? "none", { label: shown });
    const box = can ? `<input type="checkbox" class="aiimg-rd-cellsel" data-cell="${esc(key)}"${sel ? " checked" : ""} aria-label="${esc(L("AIIMG.Ready.SelectCell", { name: r.name, col: labelOf(c) }))}" data-focus="sel-${esc(key)}">` : "";
    return `<td class="aiimg-rd-cell${sel ? " is-selected" : ""}" data-state="${state}">
      <div class="aiimg-rd-cellin">${box}<button type="button" class="aiimg-rd-open" data-action="openCell" data-cell="${esc(key)}" data-tooltip="${esc(tip)}" aria-label="${esc(tip)}" data-focus="open-${esc(key)}">${pill}</button></div></td>`;
  }

  #planHTML(cols) {
    const p = this.plan;
    const colLabel = (k) => { const c = cols.find((x) => x.key === k); return c ? labelOf(c) : k; };
    if (!p) return `<div class="aiimg-rd-plan"><p class="aiimg-rd-empty">${esc(L(this.selected.size ? "AIIMG.Ready.Plan.nothing" : "AIIMG.Ready.Plan.none"))}</p></div>`;
    const reason = (b) => (b.reason === "description" ? L("AIIMG.Ready.Block.description")
      : b.reason === "running" ? L("AIIMG.Ready.Block.running", { what: colLabel(b.column) })
      : b.reason === "blocked" ? L("AIIMG.Ready.Block.after", { what: colLabel(b.column) })
      : b.reason === "cycle" ? L("AIIMG.Ready.Block.cycle")
      : L("AIIMG.Ready.Block.missing", { what: colLabel(b.column) }));
    const byId = new Map(p.jobs.map((j) => [j.id, j]));
    const line = (j) => {
      const waits = j.waitsFor.map((id) => byId.get(id)).filter(Boolean).map((d) => colLabel(d.column));
      const note = j.blocked.length ? j.blocked.map(reason).join("; ") : waits.length ? L("AIIMG.Ready.Plan.waitsFor", { what: [...new Set(waits)].join(", ") }) : L("AIIMG.Ready.Plan.now");
      const tier = j.tier !== "type" ? L(`AIIMG.GenUi.Tier.${j.tier}`) : L("AIIMG.GenUi.Tier.type");
      return `<li class="aiimg-rd-job${j.blocked.length ? " is-blocked" : j.runnable ? " is-now" : ""}">
        <span class="aiimg-rd-jwho">${esc(j.actorName)}</span>
        <span class="aiimg-rd-jwhat">${esc(colLabel(j.column))}${j.label ? ` · ${esc(j.label)}` : ""} <small>${esc(tier)} · ${esc(L(`AIIMG.GenUi.Mode.${j.mode}`))}</small></span>
        <span class="aiimg-rd-jnote">${statusPillHTML(j.blocked.length ? "warn" : j.runnable ? "ok" : "running", { label: note })}</span>
        <span class="aiimg-rd-jcost">${j.est.cost > 0 ? esc(L("AIIMG.Kit.UpTo", { usd: money(j.est.cost) })) : esc(L("AIIMG.Ready.Free"))}</span></li>`;
    };
    const stages = p.stages.map((s) => `<section class="aiimg-rd-stage"><h3>${esc(L(s.stage === 1 ? "AIIMG.Ready.Plan.stage1" : "AIIMG.Ready.Plan.stageN", { n: s.stage, what: s.columns.map(colLabel).join(" + ") }))}</h3>
      <ol>${s.ids.map((id) => line(byId.get(id))).join("")}</ol></section>`).join("");
    const extra = [
      this.planEmpty.length ? `<p class="aiimg-rd-note">${esc(plural("AIIMG.Ready.Plan.emptyCells", this.planEmpty.length, { one: "{n} selected cell has nothing to do under its recipe.", other: "{n} selected cells have nothing to do under their recipe." }))}</p>` : "",
      ...this.planErrors.map((e) => `<p class="aiimg-rd-note is-error">${esc(e.error)}</p>`)
    ].join("");
    return `<div class="aiimg-rd-plan" tabindex="-1">${stages}${extra}</div>`;
  }

  #footHTML(cols) {
    const p = this.plan;
    const n = this.selected.size;
    const colLabel = (k) => { const c = cols.find((x) => x.key === k); return c ? labelOf(c, true) : k; };
    const modes = new Set((p?.jobs ?? []).map((j) => j.mode));
    const modeWord = modes.size === 1 ? L(`AIIMG.GenUi.Mode.${[...modes][0]}`) : modes.size ? L("AIIMG.Ready.Mixed") : "";
    const rg = priceRange(p?.total ?? {});
    const total = !p ? "" : rg.same ? esc(L("AIIMG.Kit.UpTo", { usd: money(rg.high) })) : esc(L("AIIMG.Ready.Range", { low: money(rg.low), high: money(rg.high) }));
    const order = p && p.stages.length > 1 ? `<p class="aiimg-rd-order">${esc(L("AIIMG.Ready.Order", { list: p.stages.map((s) => s.columns.map(colLabel).join(" + ")).join(" → ") }))}</p>` : "";
    const jobs = p?.jobs ?? [];
    const nWait = jobs.filter((j) => !j.runnable && !j.blocked.length).length;
    const nDesc = jobs.filter((j) => j.blocked.some((b) => b.reason === "description")).length;
    const nBlock = jobs.filter((j) => j.blocked.length && !j.blocked.some((b) => b.reason === "description")).length;
    const waitParts = [
      nWait ? plural("AIIMG.Ready.Waiting", nWait, { one: "{n} waits for an earlier stage", other: "{n} wait for an earlier stage" }) : "",
      nDesc ? plural("AIIMG.Ready.NoDesc", nDesc, { one: "{n} needs a description", other: "{n} need a description" }) : "",
      nBlock ? plural("AIIMG.Ready.Blocked", nBlock, { one: "{n} has no source to start from", other: "{n} have no source to start from" }) : ""
    ].filter(Boolean);
    const wait = waitParts.length ? `<p class="aiimg-rd-wait"><i class="fa-solid fa-hourglass-half" aria-hidden="true"></i> ${esc(waitParts.join(" · "))} <button type="button" class="aiimg-rd-link" data-action="togglePlan" data-focus="plan2">${esc(L(this.planOpen ? "AIIMG.Ready.ShowGrid" : "AIIMG.Ready.ShowPlan"))}</button></p>` : "";
    const summary = n ? `${esc(plural("AIIMG.Ready.Selected", n, { one: "{n} cell selected", other: "{n} cells selected" }))}${modeWord ? ` · ${esc(modeWord)}` : ""}${total ? ` · <strong>${total}</strong>` : ""}`
      : esc(L("AIIMG.Ready.NothingSelected"));
    const run = p?.runnable ?? { cost: 0, count: 0, ids: [] };
    const runMode = (p?.jobs ?? []).filter((j) => j.runnable).every((j) => j.mode === "batch") ? "batch" : "fast";
    const chip = run.ids.length ? costChipHTML({ cost: run.cost, mode: runMode, source: (p?.jobs ?? []).some((j) => j.runnable && j.est.source === "table") ? "table" : "learned" }, { showMode: false }) : "";
    const wallet = moneyMeterHTML(liveWallet({ cost: run.cost, count: run.count, mode: runMode }), { compact: true, line: true, limitAction: "" });
    const result = this.#resultHTML();
    // "Uzupełnij braki · do ~$0.09" (the kit's chip carries the price and where it comes from; free work says so)
    const fillPrice = !run.ids.length ? "" : run.cost > 0 ? ` · ${chip}` : ` · ${esc(L("AIIMG.Ready.Free"))}`;
    return `<footer class="aiimg-rd-foot">
      <div class="aiimg-rd-sum"><p class="aiimg-rd-line">${summary}</p>${order}${wait}${result}</div>
      <div class="aiimg-rd-wallet">${wallet}</div>
      <div class="aiimg-rd-actions">
        <button type="button" data-action="selectGaps" data-focus="gaps"${this.busy ? " disabled" : ""}><i class="fa-solid fa-list-check" aria-hidden="true"></i> ${esc(L("AIIMG.Ready.SelectGaps"))}</button>
        ${n ? `<button type="button" data-action="clearSel" data-focus="clear"${this.busy ? " disabled" : ""}>${esc(L("AIIMG.Ready.Clear"))}</button>` : ""}
        <button type="button" data-action="togglePlan" data-focus="plan" aria-pressed="${this.planOpen}"><i class="fa-solid ${this.planOpen ? "fa-table-cells" : "fa-list-ol"}" aria-hidden="true"></i> ${esc(L(this.planOpen ? "AIIMG.Ready.ShowGrid" : "AIIMG.Ready.ShowPlan"))}</button>
        <button type="button" class="aiimg-rd-go" data-action="fill" data-focus="fill"${this.busy || !run.ids.length ? " disabled" : ""}>${this.busy ? '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ' : '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> '}${esc(L("AIIMG.Ready.FillNone"))}${fillPrice}</button>
      </div>
    </footer>`;
  }

  #resultHTML() {
    const r = this.result;
    if (!r) return "";
    const parts = [];
    if (r.sent) parts.push(plural("AIIMG.Ready.Result.sent", r.sent, { one: "{n} job sent", other: "{n} jobs sent" }));
    if (r.waiting && r.sent) parts.push(plural("AIIMG.Ready.Result.waiting", r.waiting, { one: "{n} waits for the next stage: press the button again when this one is done", other: "{n} wait for the next stage: press the button again when this one is done" }));
    const fails = r.failed.map((f) => `<li>${esc(f.label)}: ${esc(f.error)}</li>`).join("");
    return `<div class="aiimg-rd-result" role="status">${parts.length ? `<p>${esc(parts.join(" · "))}</p>` : ""}${fails ? `<ul class="aiimg-rd-fails">${fails}</ul>` : ""}</div>`;
  }

  // ---------------------------------------------------------------------------------------------- events

  _onRender(context, options) {
    super._onRender?.(context, options);
    if (!options.isFirstRender) return;
    const el = this.element;
    el.addEventListener("change", (ev) => this.#onChange(ev));
    el.addEventListener("click", (ev) => {
      const box = ev.target.closest?.("input.aiimg-rd-cellsel");
      if (box) this.#onCellBox(box, ev);
    });
    el.addEventListener("input", (ev) => { if (ev.target.name === "desc") this.descDraft.set(ev.target.dataset.uuid, ev.target.value); });
    const refresh = () => this.#scheduleRefresh();
    for (const h of ["updateActor", "createToken", "deleteToken", "updateToken", "createCombatant", "deleteCombatant", "updateCombat", "deleteCombat",
      "aiImageGen.batchUpdate", "moinensAiGen.jobsUpdate", "moinensAiGen.readinessUpdate", "moinensAiGen.recipesUpdate", "moinens-talking-heads.genProgress"]) {
      this.hooks.push([h, Hooks.on(h, refresh)]);
    }
    this.hooks.push(["controlToken", Hooks.on("controlToken", () => { if (this.source === "selected") this.#scheduleRefresh(); })]);
    const off = game.modules.get(MODULE_ID)?.api?.depthMaps?.onChange?.(refresh);
    if (off) this.offDepth = off;
  }

  _onClose(options) {
    for (const [name, id] of this.hooks) Hooks.off(name, id);
    this.hooks = [];
    try { this.offDepth?.(); } catch { /* gone */ }
    clearTimeout(this.#refreshTimer);
    super._onClose?.(options);
  }

  #scheduleRefresh() {
    clearTimeout(this.#refreshTimer);
    this.dirty = true;
    this.#refreshTimer = setTimeout(() => { if (this.rendered && !this.busy) this.render(); }, 350);
  }

  async #onChange(ev) {
    const t = ev.target;
    if (t.name === "folder") { this.folderId = t.value; savePrefs({ folder: t.value }); this.selected.clear(); this.dirty = true; return this.render(); }
    if (t.name === "scene") {
      const ids = new Set(this.sceneIds.length ? this.sceneIds : [canvas?.scene?.id].filter(Boolean));
      t.checked ? ids.add(t.value) : ids.delete(t.value);
      this.sceneIds = [...ids];
      savePrefs({ scenes: this.sceneIds });
      this.keepScenesOpen = true;
      this.dirty = true;
      return this.render();
    }
    if (t.name === "recipe") { this.recipeId = t.value; savePrefs({ recipe: t.value }); return this.render(); }
    if (t.name === "desc") {
      const uuid = t.dataset.uuid;
      const text = String(t.value ?? "").trim();
      this.descDraft.set(uuid, text);
      saveDescription(uuid, text);
      return this.render();
    }
    if (t.classList.contains("aiimg-rd-rowsel")) {
      const uuid = t.dataset.row;
      const cols = this.#columns();
      const sts = this.statuses.get(uuid) ?? new Map();
      const keys = cols.filter((c) => selectable(c, sts.get(c.key)?.state) && GAP_STATES.includes(sts.get(c.key)?.state)).map((c) => cellKey(uuid, c.key));
      this.selected = toggleCells(this.selected, keys);
      this.result = null;
      return this.render();
    }
  }

  /** Click on a cell's checkbox: toggle; with Shift, the rectangle from the last clicked cell (selectable cells only). */
  #onCellBox(box, ev) {
    const key = box.dataset.cell;
    if (ev.shiftKey && this.anchorCell && this.anchorCell !== key) {
      const cols = this.#columns();
      const keys = rangeCells(this.rows.map((r) => r.actorUuid), cols.map((c) => c.key), this.anchorCell, key)
        .filter((k) => { const { actorUuid, column } = splitCell(k); return selectable(cols.find((c) => c.key === column), this.#state(actorUuid, column)); });
      const on = box.checked;
      for (const k of keys) on ? this.selected.add(k) : this.selected.delete(k);
    } else {
      box.checked ? this.selected.add(key) : this.selected.delete(key);
    }
    this.anchorCell = key;
    this.result = null;
    this.render();
  }

  static #onSource(_ev, t) {
    if (!SOURCES.includes(t.dataset.source) || t.dataset.source === this.source) return;
    this.source = t.dataset.source;
    this.keepScenesOpen = false;
    this.dirty = true;
    savePrefs({ source: this.source });
    this.selected.clear();
    this.result = null;
    this.render();
  }

  static async #onOpenCell(_ev, t) {
    const { actorUuid, column } = splitCell(t.dataset.cell);
    const entry = this.#columns().find((c) => c.key === column);
    const actor = await fromUuid(actorUuid).catch(() => null);
    if (!entry || !actor) return;
    try { await entry.open(actor, { focus: column }); }
    catch (e) { console.error(`${MODULE_ID} | readiness open ${column}`, e); ui.notifications.error(String(e?.message ?? e)); }
  }

  static #onSelectColumn(_ev, t) {
    const col = t.dataset.col;
    const c = this.#columns().find((x) => x.key === col);
    const keys = this.rows.filter((r) => GAP_STATES.includes(this.#state(r.actorUuid, col)) && selectable(c, this.#state(r.actorUuid, col))).map((r) => cellKey(r.actorUuid, col));
    this.selected = toggleCells(this.selected, keys);
    this.result = null;
    this.render();
  }

  /** "Zaznacz braki": every gap the row's recipe wants (missing, outdated or failed), nothing else. */
  static #onSelectGaps() {
    this.selected = new Set(gapCells(this.rows, this.#columns(), (u, c) => this.#state(u, c), (row, col) => wants(row.recipe, col.key)));
    this.result = null;
    if (!this.selected.size) ui.notifications.info(L("AIIMG.Ready.NoGaps"));
    this.render();
  }

  static #onClear() { this.selected.clear(); this.result = null; this.render(); }
  static #onTogglePlan() { this.planOpen = !this.planOpen; this.render(); }
  static #onRefresh() { this.dirty = true; this.render(); }

  static async #onSheetDesc(_ev, t) {
    const uuid = t.dataset.uuid;
    const a = await fromUuid(uuid).catch(() => null);
    const d = a ? sheetDescription(a.system ?? {}) : { text: "" };
    if (!d.text) return;
    this.descDraft.set(uuid, d.text);
    saveDescription(uuid, d.text);
    ui.notifications.info(L("AIIMG.Ready.FromSheetDone", { name: a.name }));
    this.render();
  }

  /**
   * "Uzupełnij braki": confirm, then hand the stage-1 specs to their owners' run (grouped per column, columns in plan
   * order). Later stages are NOT sent here (part 2 chains them); the footer says which cells wait.
   */
  static async #onFill() {
    if (this.busy) return;
    await this.#computePlan();
    const p = this.plan;
    if (!p?.runnable.ids.length) return this.render();
    const cols = this.#columns();
    const colLabel = (k) => labelOf(cols.find((x) => x.key === k) ?? { key: k });
    const run = p.jobs.filter((j) => j.runnable);
    const byCol = new Map();
    for (const j of run) { const l = byCol.get(j.column) ?? []; l.push(j); byCol.set(j.column, l); }
    const lines = [...byCol.entries()].map(([col, list]) => {
      const cost = list.reduce((a, j) => a + j.est.cost, 0);
      return `<li>${esc(colLabel(col))}: ${esc(list.map((j) => j.actorName).join(", "))} · ${esc(cost > 0 ? L("AIIMG.Kit.UpTo", { usd: money(cost) }) : L("AIIMG.Ready.Free"))}</li>`;
    }).join("");
    const later = p.jobs.length - run.length;
    const ok = await DialogV2.confirm({
      window: { title: L("AIIMG.Ready.Confirm.Title") },
      content: `<p>${esc(L("AIIMG.Ready.Confirm.Text", { n: run.length }))}</p><ul>${lines}</ul>
        <p><strong>${esc(L("AIIMG.Ready.Confirm.Total", { price: L("AIIMG.Kit.UpTo", { usd: money(p.runnable.cost) }) }))}</strong></p>
        ${later ? `<p class="hint">${esc(plural("AIIMG.Ready.Confirm.Later", later, { one: "{n} more selected cell is not sent now.", other: "{n} more selected cells are not sent now." }))}</p>` : ""}`,
      yes: { label: L("AIIMG.Ready.Confirm.Yes"), icon: "fa-solid fa-wand-magic-sparkles" },
      no: { label: L("AIIMG.Ready.Confirm.No"), default: true },
      rejectClose: false, modal: true
    });
    if (!ok) return;
    this.busy = true;
    await this.render();
    const failed = [], failedSpecIds = [];
    let sent = 0;
    try {
      for (const c of cols) {
        const list = byCol.get(c.key);
        if (!list?.length || !c.run) continue;
        let res;
        try { res = await c.run(list, { recipeOf: (uuid) => this.rows.find((r) => r.actorUuid === uuid)?.recipe ?? null }); }
        catch (e) { res = { ok: [], failed: list.map((j) => ({ id: j.id, error: String(e?.message ?? e) })) }; }
        sent += res?.ok?.length ?? 0;
        for (const f of res?.failed ?? []) {
          failedSpecIds.push(f.id);
          const j = list.find((x) => x.id === f.id);
          failed.push({ label: j ? `${j.actorName} · ${colLabel(j.column)}` : f.id, error: f.error });
        }
      }
    } finally {
      this.busy = false;
      this.dirty = true;
      this.result = { sent, failed, waiting: later };
      // sent cells leave the selection; failed ones stay selected (fix the cause, press again)
      const failedIds = new Set(failedSpecIds);
      for (const j of run) if (!failedIds.has(j.id)) this.selected.delete(cellKey(j.actorUuid, j.column));
      if (sent) ui.notifications.info(plural("AIIMG.Ready.Result.sent", sent, { one: "{n} job sent", other: "{n} jobs sent" }));
      if (failed.length) ui.notifications.warn(L("AIIMG.Ready.Result.failed", { n: failed.length }));
      if (this.rendered) this.render();
    }
  }
}
