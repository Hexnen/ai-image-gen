// "Karta postaci" window (portrait menu > Karta postaci, GM only): the character's reference sheet, its versions, the
// images it is built from (portrait, token, outside images: drop / paste / file / Foundry file picker), notes, and one
// run button with the price. The type's template sheet and main prompt come from Ustawienia > "Karta postaci".
import { MODULE_ID } from "../constants.mjs";
import { safeMessage } from "../redact.mjs";
import { fmtMoney } from "../gen-rules.mjs";
import { listModels, PROVIDERS } from "../providers/index.mjs";
import { charRefState, saveCharRefState, describeRun, runCharRef, uploadInput } from "./charref-flow.mjs";
import { addInputs, removeInput, toggleInput, useVersion, removeVersion, MAX_EXTERNAL, MAX_NOTES } from "./charref-core.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { scope } from "../sync/scope.mjs";
import { routeUrl } from "../route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const route = (p) => (p ? routeUrl(p) : "");
const PREFS_KEY = `${MODULE_ID}.charRefPrefs`;
const prefs = () => { try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; } };
const savePref = (p) => { try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs(), ...p })); } catch { /* no storage */ } };

export class CharRefApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-charref"],
    tag: "div",
    window: { title: "AIIMG.CharRef.Title", icon: "fa-solid fa-id-card", resizable: true },
    position: { width: 600, height: "auto" },
    actions: {
      run: CharRefApp.#onRun,
      cancelRun: CharRefApp.#onCancel,
      zoom: CharRefApp.#onZoom,
      useVersion: CharRefApp.#onUseVersion,
      removeVersion: CharRefApp.#onRemoveVersion,
      removeInput: CharRefApp.#onRemoveInput,
      uploadInput: CharRefApp.#onUploadInput,
      pickInput: CharRefApp.#onPickInput,
      openSettings: CharRefApp.#onOpenSettings
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/charref.hbs`, scrollable: [""] } };

  /** Open (or focus) the window of one actor (GM only). */
  static open(actor) {
    if (!game.user?.isGM) { ui.notifications.warn(L("AIIMG.CharRef.GmOnly")); return null; }
    if (actor?.documentName !== "Actor" || !actor.uuid) return null;
    const id = `${MODULE_ID}-charref-${actor.uuid.replace(/[^A-Za-z0-9]/g, "-")}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.render({ force: true }); existing.bringToFront?.(); return existing; }
    const app = new this({ id, actor });
    app.render({ force: true });
    return app;
  }

  #busy = false;
  #error = "";
  #ctl = null;
  #hooks = scope();   // C6: this window's hooks, dropped together on close

  constructor({ actor, ...options }) {
    super(options);
    this.actor = actor;
  }

  get title() { return F("AIIMG.CharRef.TitleFor", { name: this.actor?.name ?? "" }); }

  async _prepareContext() {
    const s = charRefState(this.actor);
    const d = describeRun(this.actor, s);
    const when = (at) => (at ? new Date(at).toLocaleString(game.i18n?.lang || undefined) : "");
    const why = (p) => (p ? L(`AIIMG.Gen.Current.Why.${p}`) : "");
    const own = [
      { name: "usePortrait", label: L("AIIMG.Target.portrait"), img: d.own.portrait, on: s.usePortrait },
      { name: "useToken", label: L("AIIMG.Target.token"), img: d.own.token, on: s.useToken }
    ].map((o) => ({
      name: o.name, label: o.label, src: o.img.src && o.img.problem !== "video" ? route(o.img.src) : "",
      problem: why(o.img.problem), checked: o.on && !o.img.problem, disabled: this.#busy || !!o.img.problem
    }));
    const model = listModels(d.cfg.provider).find((m) => m.id === d.cfg.model)?.label ?? d.cfg.model;
    const quality = d.cfg.provider === "openai" ? L(`AIIMG.Quality.${d.cfg.quality}`) : d.cfg.provider === "gemini" ? d.cfg.imageSize : "";
    const price = d.est.limit > 0 ? F("AIIMG.Gen.UpTo", { usd: fmtMoney(d.est.limit) }) : "?";
    const roles = d.counts;
    const imagesText = [
      roles.subjects ? F("AIIMG.CharRef.RoleSubjects", { n: roles.subjects }) : "",
      roles.template ? L("AIIMG.CharRef.RoleTemplate") : "",
      roles.styles ? F("AIIMG.CharRef.RoleStyles", { n: roles.styles }) : ""
    ].filter(Boolean).join(" · ") + ` (${d.plan.length}/${d.max})`;
    const blockText = d.blocker === "tooMany" ? F("AIIMG.CharRef.Block.tooMany", { total: d.plan.length, max: d.max })
      : d.blocker === "noKey" ? F("AIIMG.Gen.Block.noKey", { provider: PROVIDERS[d.cfg.provider]?.label ?? d.cfg.provider })
      : d.blocker ? L(`AIIMG.CharRef.Block.${d.blocker}`) : "";
    return {
      id: this.id,
      busy: this.#busy,
      error: this.#error,
      sheet: s.path ? { path: s.path, src: route(s.path) } : null,
      use: s.use,
      others: s.versions.filter((v) => v.path !== s.path).map((v) => ({ path: v.path, src: route(v.path), when: when(v.at) })),
      own,
      inputs: s.inputs.map((i) => ({ ...i, src: route(i.path), name: i.name || i.path.split("/").pop() })),
      inputCount: `${s.inputs.length}/${MAX_EXTERNAL}`,
      canAdd: s.inputs.length < MAX_EXTERNAL,
      notes: s.notes,
      template: d.charRef.template
        ? { path: d.charRef.template, src: route(d.charRef.template), text: d.charRef.template.split("/").pop() }
        : { text: L("AIIMG.CharRef.NoTemplate") },
      modelText: [model, quality, `${d.cfg.width}×${d.cfg.height}`].filter(Boolean).join(" · "),
      imagesText,
      prompt: d.prompt,
      promptOpen: !!prefs().promptOpen,
      block: blockText,
      runOff: this.#busy || !!d.blocker,
      runLabel: `${L(s.path ? "AIIMG.CharRef.RunAgain" : "AIIMG.CharRef.Run")} · ${price}`
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#hooks.on("updateActor", (a) => { if (a === this.actor && !this.#busy) this.render(); });
    // paste anywhere in the window adds the pasted images (not while typing in the notes)
    this.element.addEventListener("paste", (ev) => {
      if (ev.target?.closest?.("textarea, input[type=text]")) return;
      const files = [...(ev.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (files.length) { ev.preventDefault(); this.#addFiles(files); }
    });
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
    this.#ctl?.abort();
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    for (const name of ["usePortrait", "useToken", "use"]) {
      el.querySelector(`input[name=${name}]`)?.addEventListener("change", (ev) => this.#patch({ [name]: ev.target.checked }));
    }
    el.querySelectorAll("input[name=input]").forEach((c) => c.addEventListener("change", (ev) => this.#save(toggleInput(charRefState(this.actor), c.dataset.path, ev.target.checked))));
    el.querySelector("textarea[name=notes]")?.addEventListener("change", (ev) => this.#patch({ notes: String(ev.target.value).slice(0, MAX_NOTES) }));
    el.querySelector("details.aiimg-prompt")?.addEventListener("toggle", (ev) => { savePref({ promptOpen: ev.target.open }); this.setPosition({ height: "auto" }); });
    el.querySelector("input[name=inputFiles]")?.addEventListener("change", (ev) => { this.#addFiles([...ev.target.files]); ev.target.value = ""; });
    const drop = el.querySelector("[data-role=drop]");
    if (drop) {
      drop.addEventListener("dragover", (ev) => { ev.preventDefault(); drop.classList.add("is-over"); });
      drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
      drop.addEventListener("drop", (ev) => {
        ev.preventDefault();
        drop.classList.remove("is-over");
        const files = [...(ev.dataTransfer?.files ?? [])];
        if (files.length) return this.#addFiles(files);
        // a Foundry drag (file picker / image tile): {type, src} or a plain path
        let path = "";
        try { const d = JSON.parse(ev.dataTransfer.getData("text/plain")); path = d?.src ?? d?.texture?.src ?? ""; } catch { path = ev.dataTransfer?.getData("text/plain") ?? ""; }
        if (path) this.#addPaths([{ path, name: String(path).split("/").pop() }]);
      });
      drop.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); el.querySelector("input[name=inputFiles]")?.click(); } });
    }
  }

  async #save(state) {
    try { await saveCharRefState(this.actor, state); } catch (e) { this.#error = safeMessage(e?.message ?? String(e)); }
    return this.render();
  }

  #patch(p) { return this.#save({ ...charRefState(this.actor), ...p }); }

  async #addPaths(list) {
    const { state, refused } = addInputs(charRefState(this.actor), list);
    if (refused) ui.notifications.warn(F("AIIMG.CharRef.TooManyInputs", { max: MAX_EXTERNAL }));
    return this.#save(state);
  }

  /** Upload outside files (original bytes) next to the actor's sheets, then add them. */
  async #addFiles(files) {
    const room = MAX_EXTERNAL - charRefState(this.actor).inputs.length;
    if (files.length > room) ui.notifications.warn(F("AIIMG.CharRef.TooManyInputs", { max: MAX_EXTERNAL }));
    const added = [];
    for (const f of files.slice(0, Math.max(0, room))) {
      try { added.push({ path: await uploadInput(this.actor, f), name: f.name || "pasted" }); }
      catch (e) { ui.notifications.warn(safeMessage(e?.message ?? String(e))); }
    }
    if (added.length) return this.#addPaths(added);
  }

  static async #onRun() {
    if (this.#busy) return;
    this.#busy = true;
    this.#error = "";
    this.#ctl = new AbortController();
    await this.render();
    try {
      const r = await runCharRef(this.actor, { signal: this.#ctl.signal });
      ui.notifications.info(F("AIIMG.CharRef.Done", { name: foundry.utils.escapeHTML(this.actor.name ?? ""), usd: fmtMoney(r.cost) }));
    } catch (e) {
      console.error(`${MODULE_ID} | charref`, e);
      this.#error = e?.name === "AbortError" ? L("AIIMG.CharRef.Cancelled") : safeMessage(e?.message ?? String(e));
    }
    this.#busy = false;
    this.#ctl = null;
    return rerender(this);
  }

  static #onCancel() { this.#ctl?.abort(); }

  static #onZoom(event, target) {
    const Popout = foundry.applications.apps.ImagePopout;
    new Popout({ src: target.dataset.src, window: { title: this.actor?.name ?? "" } }).render({ force: true });
  }

  static #onUseVersion(event, target) { return this.#save(useVersion(charRefState(this.actor), target.dataset.path)); }
  static #onRemoveVersion(event, target) { return this.#save(removeVersion(charRefState(this.actor), target.dataset.path)); }
  static #onRemoveInput(event, target) { return this.#save(removeInput(charRefState(this.actor), target.dataset.path)); }
  static #onUploadInput() { this.element.querySelector("input[name=inputFiles]")?.click(); }

  static #onPickInput() {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", callback: (path) => this.#addPaths([{ path, name: String(path).split("/").pop() }]) }).render({ force: true });
  }

  static async #onOpenSettings() {
    const { ImageConfigApp } = await import("../config-app.mjs");
    const { charRefTypeKey } = await import("./charref-flow.mjs");
    ImageConfigApp.open({ typeKey: charRefTypeKey(this.actor), tab: "charref" });
  }
}
