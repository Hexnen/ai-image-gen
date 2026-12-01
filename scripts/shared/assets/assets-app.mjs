// moinen-assets: the "Zasoby" / "Assets" window (GM). One list from the manifests of every module that registered assets on
// this page: for each asset its source (and whether it is reachable), what this browser holds, size, licence, and the
// buttons "download to this browser" (a remote source asks first, with the size) and "remove old versions from this
// browser"; plus whether the browser granted persistent storage. The class is built on first use (no Foundry globals at
// import, so node can import index.mjs).
import { assetBytes, blobsOf, mb, LOADABLE } from "./manifest.mjs";
import { t } from "./text.mjs";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const APP_ID = "moinen-assets-window";
let Cls = null;

/** Ask the GM before a remote download (used by the window and by modules: assets(...).load({confirmSource})). */
export async function confirmDownload({ bytes, asset }) {
  const lang = game.i18n?.lang ?? "en";
  let host = "?";
  try { host = new URL(asset.source.url).host; } catch { /* keep ? */ }
  return foundry.applications.api.DialogV2.confirm({
    window: { title: t(lang, "confirm.title") },
    content: `<p>${t(lang, "confirm.body", { mb: esc(mb(bytes)), host: esc(host) })}</p>`
  });
}

function buildClass() {
  const { ApplicationV2 } = foundry.applications.api;
  return class AssetsApp extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: APP_ID,
      classes: ["moinen-assets"],
      tag: "div",
      window: { title: "Zasoby", icon: "fa-solid fa-box-archive", resizable: true },
      position: { width: 620, height: "auto" },
      actions: { load: AssetsApp.#onLoad, prune: AssetsApp.#onPrune, refresh: AssetsApp.#onRefresh }
    };

    page = null;
    rows = [];
    busy = new Map();     // "module|id" -> {stage, loaded, total}
    notes = new Map();    // "module|id" -> message
    note = "";
    storage = { persisted: null, estimate: null };
    get lang() { return game.i18n?.lang ?? "en"; }
    get title() { return t(this.lang, "title"); }

    async _prepareContext() {
      const list = await this.page.allAssets();
      this.rows = [];
      for ( const { moduleId, asset } of list ) {
        let state;
        try { state = await this.page.modules.get(moduleId).state(asset.id, { fresh: true }); }
        catch (e) { state = { source: null, reachable: false, browser: null, why: e?.message }; }
        this.rows.push({ moduleId, asset, state, key: `${moduleId}|${asset.id}` });
      }
      this.storage = { persisted: await this.page.env.persisted?.(), estimate: await this.page.env.estimate?.() };
      return {};
    }

    #rowHTML(r) {
      const L = (k, v) => t(this.lang, k, v);
      const a = r.asset, s = r.state ?? {}, b = s.browser;
      const loadable = LOADABLE.includes(a.kind);
      let src = a.source?.note ?? "";
      if ( a.source?.type === "server" ) src = `${L("source.server", { path: a.source.path })}${s.reachable != null ? `: ${L(`reach.${s.reachable}`)}` : ""}`;
      else if ( a.source?.type === "url" ) { let host = "?"; try { host = new URL(a.source.url).host; } catch { /* ? */ } src = L("source.remote", { host, revision: a.source.revision ?? "?" }); }
      const brow = !loadable || !b ? "—" : `${L("browser.cached", { cached: b.cached, blobs: b.blobs, mb: mb(b.bytes) })}${b.inMemory ? `, ${L("browser.memory")}` : ""}`;
      const busy = this.busy.get(r.key);
      const pct = busy?.total ? Math.floor((busy.loaded / busy.total) * 100) : null;
      return `<section class="ma-row" data-key="${esc(r.key)}">
        <header><b>${esc(a.title ?? a.id)}</b> <code>${esc(a.id)}@${esc(a.version)}</code></header>
        <dl>
          <dt>${esc(L("module"))}</dt><dd>${esc(game.modules.get(r.moduleId)?.title ?? r.moduleId)}</dd>
          <dt>${esc(L("kind"))}</dt><dd>${esc(a.kind)}</dd>
          <dt>${esc(L("size"))}</dt><dd>${esc(mb(assetBytes(a)))} (${blobsOf(a).length})</dd>
          <dt>${esc(L("licence"))}</dt><dd>${esc(a.licence ?? "?")}</dd>
          <dt>${esc(L("source"))}</dt><dd class="${s.reachable === false ? "ma-bad" : ""}">${esc(src || "—")}</dd>
          <dt>${esc(L("browser"))}</dt><dd class="${b && b.cached === b.blobs ? "ma-ok" : ""}">${esc(brow)}</dd>
        </dl>
        ${loadable ? `<div class="ma-btns"><button type="button" data-action="load" data-key="${esc(r.key)}"${busy ? " disabled" : ""}><i class="fa-solid fa-download" aria-hidden="true"></i> ${esc(L("load"))}</button></div>` : ""}
        <div class="ma-progress" ${busy ? "" : "hidden"}><progress max="100" ${pct == null ? "" : `value="${pct}"`}></progress> <span>${esc(busy ? `${L(`stage.${busy.stage ?? "download"}`)}${busy.total ? ` ${mb(busy.loaded)} / ${mb(busy.total)}` : ""}` : "")}</span></div>
        ${this.notes.get(r.key) ? `<p class="ma-note">${esc(this.notes.get(r.key))}</p>` : ""}
      </section>`;
    }

    async _renderHTML() {
      const L = (k, v) => t(this.lang, k, v);
      const st = this.page.stats, est = this.storage.estimate;
      const div = document.createElement("div");
      div.className = "ma-body";
      div.innerHTML = `<style>
          .moinen-assets .ma-body{display:flex;flex-direction:column;gap:.6rem;padding:.25rem}
          .moinen-assets .ma-row{border:1px solid var(--color-border, #7777);border-radius:6px;padding:.5rem .7rem}
          .moinen-assets dl{display:grid;grid-template-columns:max-content 1fr;gap:.1rem .8rem;margin:.4rem 0}
          .moinen-assets dt{opacity:.75} .moinen-assets dd{margin:0}
          .moinen-assets .ma-ok{color:var(--color-level-success, #3a3)} .moinen-assets .ma-bad{color:var(--color-level-error, #c33)}
          .moinen-assets .ma-btns{display:flex;flex-wrap:wrap;gap:.3rem} .moinen-assets .ma-btns button{flex:0 1 auto;width:auto}
          .moinen-assets progress{width:60%} .moinen-assets .ma-note,.moinen-assets .ma-foot{font-size:.85em;opacity:.85;margin:.3rem 0 0}
        </style>
        <p>${esc(L("intro"))}</p>
        ${this.page.env.secure === false ? `<p class="ma-note ma-bad">${esc(L("insecure"))}</p>` : ""}
        ${this.rows.length ? this.rows.map((r) => this.#rowHTML(r)).join("") : `<p>${esc(L("none"))}</p>`}
        <div class="ma-btns"><button type="button" data-action="refresh"><i class="fa-solid fa-rotate" aria-hidden="true"></i> ${esc(L("refresh"))}</button>
          <button type="button" data-action="prune"><i class="fa-solid fa-broom" aria-hidden="true"></i> ${esc(L("prune"))}</button></div>
        ${this.note ? `<p class="ma-note">${esc(this.note)}</p>` : ""}
        <p class="ma-foot">${esc(L("persisted", { state: L(`persisted.${this.storage.persisted ?? null}`) }))}${est?.quota ? ` ${esc(L("usage", { used: mb(est.usage), quota: mb(est.quota) }))}` : ""}</p>
        <p class="ma-foot">${esc(L("stats", { memory: mb(st.memory), cache: mb(st.cache), server: mb(st.server), remote: mb(st.remote), rejected: st.rejected, retries: st.retries }))}</p>`;
      return div;
    }

    _replaceHTML(result, content) { content.replaceChildren(result); }

    #row(target) { return this.rows.find((r) => r.key === target.closest("[data-key]")?.dataset.key) ?? null; }

    /** Progress in place (no full render per chunk). */
    #progress(r, p) {
      this.busy.set(r.key, { ...(this.busy.get(r.key) ?? {}), ...p });
      const box = this.element?.querySelector(`.ma-row[data-key="${CSS.escape(r.key)}"] .ma-progress`);
      if ( !box ) return;
      const b = this.busy.get(r.key);
      box.hidden = false;
      const bar = box.querySelector("progress");
      if ( b.total ) bar.value = Math.floor((b.loaded / b.total) * 100); else bar.removeAttribute("value");
      box.querySelector("span").textContent = `${t(this.lang, `stage.${b.stage ?? "download"}`)}${b.total ? ` ${mb(b.loaded)} / ${mb(b.total)}` : ""}`;
    }

    static async #onLoad(ev, target) {
      const r = this.#row(target);
      if ( !r || this.busy.has(r.key) ) return;
      this.busy.set(r.key, { stage: "cache", loaded: 0, total: 0 });
      this.notes.delete(r.key);
      await this.render();
      try {
        const files = await this.page.modules.get(r.moduleId).load(r.asset.id, {
          keepMs: 0, allowSource: true, confirmSource: confirmDownload,
          onStage: (stage) => this.#progress(r, { stage }), onProgress: (p) => this.#progress(r, { loaded: p.loaded, total: p.total })
        });
        this.notes.set(r.key, t(this.lang, "done.load", { mb: mb([...files.values()].reduce((n, x) => n + x.byteLength, 0)) }));
      } catch (e) {
        console.warn("moinen-assets |", e);
        this.notes.set(r.key, t(this.lang, "failed", { why: e?.message ?? String(e) }));
      } finally {
        this.busy.delete(r.key);
        // No `if ( this.rendered )` guard: in v14 `rendered` is false while a render is still being built (NONE/RENDERING), so the
        // guard could leave the window on a stale first render. render() without force waits in the same semaphore as close
        // and does nothing for a window never opened or already closed.
        await this.render();
      }
    }

    static async #onPrune() {
      try { this.note = t(this.lang, "done.prune", { n: await this.page.prune() }); }
      catch (e) { this.note = t(this.lang, "failed", { why: e?.message ?? String(e) }); }
      this.render();
    }

    static #onRefresh() { this.note = ""; this.render(); }
  };
}

/** Open (or bring forward) the window over a page singleton. GM only. */
export function openAssetsApp(page) {
  if ( !game.user?.isGM ) return null;
  Cls ??= buildClass();
  const app = foundry.applications.instances.get(APP_ID) ?? new Cls();
  app.page = page;
  app.render({ force: true });
  if ( app.rendered ) app.bringToFront();
  return app;
}
