// Sketch agent (2026-12-08): the GM's window ("Agent szkicu"), one per scene. Opened from the "Map from sketch" window
// (button Agent) or api.sketch.agent.open(). The GM writes what to build or change; the AI builds it on the scene with
// its tools (tools.mjs) through the builder harness (agent-api.mjs). The window shows the conversation (tool chips), the
// price before (a typical message, the cap) and after (last message, the conversation), Undo of the AI's last message,
// a preview of what the AI looks at, the free check, and "Paint…" (the sketch window: the GM paints, never the AI).
import { MODULE_ID } from "../../constants.mjs";
import { conversationRows, renderText, escapeHtml as esc, fmtUsd } from "../../build/drawer-model.mjs";
import { sceneModeOf } from "../../scene/scene-mode.mjs";
import { t } from "./agent-lang.mjs";
import { getSketchAgent, keyOf, agentView } from "./agent-api.mjs";
import { checkText } from "./check.mjs";
import { typicalMessageCost, prefixTokensOf, observedOf, perMessage } from "./cost.mjs";
import { SKETCH_RULES, SKETCH_GUIDE } from "./prompt.mjs";

const { ApplicationV2 } = foundry.applications.api;
const L = (k, d) => t(k, d);
const apps = new Map();

/** Open (or focus) the agent window of a scene (default: the viewed one). */
export async function openSketchAgent({ scene = globalThis.canvas?.scene } = {}) {
  if (!game.user?.isGM) return null;
  if (!scene) { ui.notifications.warn(L("MAIG.SketchAgent.NoScene")); return null; }
  if (sceneModeOf(scene) === "totm") { ui.notifications.warn(L("MAIG.SketchAgent.Totm")); return null; }
  let app = apps.get(keyOf(scene));
  if (!app) { app = new SketchAgentApp(scene); apps.set(keyOf(scene), app); }
  await app.ready();
  await app.render({ force: true });
  app.bringToFront?.();
  return app;
}

export class SketchAgentApp extends ApplicationV2 {
  static DEFAULT_OPTIONS = {
    classes: ["maig-sketch-agent"],
    window: { icon: "fa-solid fa-robot", resizable: true },
    position: { width: 480, height: 680 },
    actions: {
      send: SketchAgentApp.#onSend, stop: SketchAgentApp.#onStop, undo: SketchAgentApp.#onUndo, newConversation: SketchAgentApp.#onNew,
      preview: SketchAgentApp.#onPreview, check: SketchAgentApp.#onCheck, paint: SketchAgentApp.#onPaint
    }
  };

  constructor(scene) {
    super({ id: `${MODULE_ID}-sketch-agent-${scene.id}` });
    this.scene = scene;
    this.agent = getSketchAgent();
    this.session = null;
    this.live = null;          // running message: { usd, requests }
    this.previewUrl = null;
    this.checkInfo = "";
    this.draft = "";
    this.sending = null;       // the text just sent, shown until the conversation has it (the first send waits on the sketch)
    this.lastBefore = null;    // the last "before" estimate, reused while a message runs
  }

  get title() { return L("MAIG.SketchAgent.Title", { name: this.scene.name }); }

  async ready() {
    if (this.session) return this.session;
    this.session = await this.agent.openSession(this.scene);
    let pending = null;
    const rerender = () => { if (pending) return; pending = setTimeout(() => { pending = null; if (this.rendered) this.render({ force: false }); }, 120); };
    this.unsub = this.session.on("*", (data, type) => {
      if (type === "user-message" || type === "turn-start") this.sending = null;
      if (type === "request-start" && !data?.retry) { this.live ??= { usd: 0, requests: 0 }; this.live.requests = data.request; }
      if (type === "request-end") { this.live ??= { usd: 0, requests: 0 }; this.live.usd += Number(data?.usd) || 0; }
      if (["tool-end", "tool-start", "assistant-message", "turn-end", "notice", "request-start", "state", "conversation", "user-message"].includes(type)) rerender();
    });
    return this.session;
  }

  /** "Before": a typical message on this model, from the price table, the size of the tools + rules and of the sketch. */
  async #before() {
    const s = this.agent.settings();
    const model = this.session?.record?.messages?.length ? this.session.record.model : s.model;
    let sketchTokens = 0;
    try { sketchTokens = (await this.agent.pack.snapshot(this.scene)).tokensEst; } catch { /* none */ }
    const prefixTokens = prefixTokensOf({ tools: this.agent.pack.tools(), rules: SKETCH_RULES, digest: SKETCH_GUIDE });
    const historyTokens = this.session?.record?.lastPromptTokens ? Math.max(0, this.session.record.lastPromptTokens - prefixTokens) : 0;
    // calibrated: this conversation's own averages once it has finished messages (cost.mjs observedOf), else the table
    const c = typicalMessageCost({ model, prefixTokens, sketchTokens, historyTokens, cacheTtl: s.cacheTtl, warmHistory: false, observed: observedOf(this.session?.record) });
    return { typical: `${fmtUsd(c.low)}–${fmtUsd(c.high)}`, cap: s.maxCostPerMessage > 0 ? fmtUsd(s.maxCostPerMessage) : "∞", model, effort: this.session?.record?.messages?.length ? this.session.record.effort : s.effort };
  }

  async _renderHTML() {
    const s = this.session;
    const busy = !!s?.busy || !!this.sending;
    const items = withSending(s ? s.transcript() : [], this.sending);
    const rows = conversationRows(items, { L: (k, d) => game.i18n.format(k, d ?? {}) });
    const log = rows.map((r) => {
      if (r.kind === "gm") return `<div class="msg gm">${r.html}</div>`;
      if (r.kind === "ai") return `<div class="msg ai">${r.html}</div>`;
      if (r.kind === "progress") return `<div class="msg progress">${r.html}</div>`;
      if (r.kind === "notice") return `<div class="msg notice ${esc(r.level)}">${esc(r.text)}</div>`;
      if (r.kind === "tools") return `<div class="chips">${r.tools.map((x) => `<span class="chip ${x.status}" title="${esc(x.name)}">${esc(L(`MAIG.SketchAgent.Tool.${x.name}`))}</span>`).join("")}</div>`;
      return "";
    }).join("") || `<p class="hint">${esc(L("MAIG.SketchAgent.Empty"))}</p>`;
    // while a message runs the estimate is not needed fresh (reading the sketch again only delays the first frame)
    const b = busy && this.lastBefore ? this.lastBefore : (this.lastBefore = await this.#before());
    const u = s?.usage?.() ?? {};
    const last = u.lastTurn;
    const costs = [
      esc(L("MAIG.SketchAgent.CostBefore", b)),
      last ? esc(L("MAIG.SketchAgent.CostLast", { usd: fmtUsd(last.usd), requests: last.requests ?? 0 })) : "",
      u.session?.usd ? esc(L("MAIG.SketchAgent.CostTotal", { usd: fmtUsd(u.session.usd) })) : "",
      (() => { const pm = perMessage(s?.record); return pm && pm.n > 1 ? esc(L("MAIG.SketchAgent.CostAvg", { n: pm.n, avg: fmtUsd(pm.avg) })) : ""; })()
    ].filter(Boolean).join(" · ");
    const liveLine = busy && this.live ? `<p class="live"><i class="fa-solid fa-spinner fa-spin" inert></i> ${esc(L("MAIG.SketchAgent.Working"))} ${esc(L("MAIG.SketchAgent.CostLive", { usd: fmtUsd(this.live.usd), n: this.live.requests }))}</p>` : "";
    const canUndo = !busy && this.agent.canUndo(this.scene);
    return `
<style>
.maig-sketch-agent .window-content{display:flex;flex-direction:column;gap:6px;padding:8px}
.maig-sketch-agent .log{flex:1;overflow-y:auto;border:1px solid var(--color-border,#888);border-radius:4px;padding:6px;min-height:120px}
.maig-sketch-agent .msg{margin:4px 0;padding:4px 6px;border-radius:4px}
.maig-sketch-agent .msg p{margin:0 0 4px}
.maig-sketch-agent .msg.gm{background:rgba(120,140,255,.15);margin-left:24px}
.maig-sketch-agent .msg.ai{background:rgba(120,120,120,.15);margin-right:24px}
.maig-sketch-agent .msg.progress{opacity:.75;font-style:italic;font-size:.92em}
.maig-sketch-agent .msg.notice{font-size:.9em;border-left:3px solid #c90}
.maig-sketch-agent .msg.notice.error{border-color:#c00}
.maig-sketch-agent .chips{display:flex;flex-wrap:wrap;gap:3px;margin:3px 0}
.maig-sketch-agent .chip{font-size:.8em;padding:1px 6px;border-radius:9px;background:rgba(127,127,127,.2)}
.maig-sketch-agent .chip.error{background:rgba(220,0,0,.25)}
.maig-sketch-agent .chip.pending{outline:1px dashed currentColor}
.maig-sketch-agent textarea{width:100%;min-height:64px;resize:vertical}
.maig-sketch-agent .row{display:flex;gap:4px;flex-wrap:wrap}
.maig-sketch-agent .row button{flex:1 1 auto;white-space:nowrap}
.maig-sketch-agent .hint,.maig-sketch-agent .cost,.maig-sketch-agent .live{font-size:.85em;opacity:.85;margin:0}
.maig-sketch-agent .preview img{max-width:100%;border:1px solid var(--color-border,#888);background:#fff}
.maig-sketch-agent pre.check{white-space:pre-wrap;font-size:.8em;max-height:140px;overflow:auto;margin:0}
</style>
<p class="hint">${esc(L("MAIG.SketchAgent.Intro"))}</p>
<div class="log">${log}</div>
${liveLine}
${this.previewUrl ? `<div class="preview"><img src="" alt="${esc(L("MAIG.SketchAgent.Preview"))}"></div>` : ""}
${this.checkInfo ? `<pre class="check">${esc(this.checkInfo)}</pre>` : ""}
<textarea name="text" placeholder="${esc(L("MAIG.SketchAgent.Placeholder"))}" ${busy ? "disabled" : ""}>${esc(this.draft)}</textarea>
<div class="row">
  ${s?.busy ? `<button type="button" data-action="stop"><i class="fa-solid fa-stop" inert></i> ${esc(L("MAIG.SketchAgent.Stop"))}</button>`
    : `<button type="button" data-action="send" ${busy ? "disabled" : ""}><i class="fa-solid fa-paper-plane" inert></i> ${esc(L("MAIG.SketchAgent.Send"))}</button>`}
  <button type="button" data-action="undo" ${canUndo ? "" : "disabled"} data-tooltip="${esc(L("MAIG.SketchAgent.UndoHint"))}"><i class="fa-solid fa-rotate-left" inert></i> ${esc(L("MAIG.SketchAgent.Undo"))}</button>
  <button type="button" data-action="newConversation" ${busy ? "disabled" : ""}><i class="fa-solid fa-plus" inert></i> ${esc(L("MAIG.SketchAgent.New"))}</button>
</div>
<div class="row">
  <button type="button" data-action="preview"><i class="fa-solid fa-eye" inert></i> ${esc(L("MAIG.SketchAgent.Preview"))}</button>
  <button type="button" data-action="check"><i class="fa-solid fa-list-check" inert></i> ${esc(L("MAIG.SketchAgent.Check"))}</button>
  <button type="button" data-action="paint" ${busy ? "disabled" : ""}><i class="fa-solid fa-paintbrush" inert></i> ${esc(L("MAIG.SketchAgent.Paint"))}</button>
</div>
<p class="cost">${costs}</p>
<p class="hint">${esc(L("MAIG.SketchAgent.Model", { model: b.model, effort: b.effort || "default" }))}</p>`;
  }

  _replaceHTML(result, content) {
    const ta = content.querySelector("textarea[name=text]");
    if (ta) this.draft = ta.value;
    const log = content.querySelector(".log");
    const atBottom = !log || log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
    content.innerHTML = result;
    const img = content.querySelector(".preview img");
    if (img && this.previewUrl) img.src = this.previewUrl;   // a blob: URL set here (sanitisers drop it from markup)
    const nlog = content.querySelector(".log");
    if (nlog && atBottom) nlog.scrollTop = nlog.scrollHeight;
    const nta = content.querySelector("textarea[name=text]");
    nta?.addEventListener("input", () => { this.draft = nta.value; });
    nta?.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); this.#send(); } });
  }

  async #send() {
    const ta = this.element?.querySelector("textarea[name=text]");
    const text = String(ta?.value ?? this.draft).trim();
    if (!text || this.session?.busy || this.sending) return;
    this.draft = "";
    this.sending = text;
    if (ta) ta.value = "";   // _replaceHTML reads the box back into the draft
    this.live = { usd: 0, requests: 0 };
    const key = keyOf(this.scene);
    this.agent.journal.begin(key, text);
    this.render({ force: false });
    let r = null;
    try { r = await this.session.send(text); }
    finally { this.agent.journal.end(key); this.live = null; this.sending = null; }
    if (r?.unsent) this.draft = r.unsent;
    this.checkInfo = "";
    if (this.previewUrl) await this.#refreshPreview();
    this.render({ force: false });
    return r;
  }

  async #refreshPreview() {
    try {
      const res = await this.agent.check(this.scene);
      const v = await agentView(this.scene, { marks: res.issues.filter((x) => x.at).slice(0, 20) });
      if (this.previewUrl) URL.revokeObjectURL(this.previewUrl);
      this.previewUrl = URL.createObjectURL(v.blob);
    } catch (e) { console.error(`${MODULE_ID} | sketch agent preview`, e); }
  }

  static #onSend() { return this.#send(); }
  static #onStop() { this.session?.stop(); }
  static async #onUndo() {
    const r = await this.agent.undo(this.scene);
    ui.notifications.info(r.ok ? L("MAIG.SketchAgent.Undone", { n: r.undone }) : L("MAIG.SketchAgent.NothingToUndo"));
    if (this.previewUrl) await this.#refreshPreview();
    this.render({ force: false });
  }
  static async #onNew() { await this.session?.newConversation(); this.render({ force: false }); }
  static async #onPreview() {
    if (this.previewUrl) { URL.revokeObjectURL(this.previewUrl); this.previewUrl = null; }
    else await this.#refreshPreview();
    this.render({ force: false });
  }
  static async #onCheck() {
    if (this.checkInfo) this.checkInfo = "";
    else { try { this.checkInfo = checkText(await this.agent.check(this.scene)); } catch (e) { this.checkInfo = String(e?.message ?? e); } }
    this.render({ force: false });
  }
  static #onPaint() { import("../sketch-app.mjs").then((m) => m.openSketch({ scene: this.scene })); }

  async _onClose(options) {
    if (this.previewUrl) { URL.revokeObjectURL(this.previewUrl); this.previewUrl = null; }
    // a running message keeps running (the session lives on); reopening shows it
    this.unsub?.();
    apps.delete(keyOf(this.scene));
    return super._onClose?.(options);
  }
}

/** The transcript with the message just sent at its end while the session has not shown it yet (PURE: dev/test-sketch-realrun.mjs). */
export function withSending(items, text) {
  if (!text || (items ?? []).some((x) => x?.role === "gm" && x.pending)) return items ?? [];
  return [...(items ?? []), { role: "gm", text, pending: true }];
}

export { renderText };
