// bugfix L-8: text-contrast audit of ai-gen windows, run in a live Foundry tab (GM):
//   const m = await import("/modules/moinens-ai-gen/dev/contrast-audit.mjs"); await m.auditAll();
//   m.contrast(element) -> {n, fails: ["ratio px opacity <tag class> text | color on bg"]}
// WCAG AA: 4.5:1 for text, 3:1 for >= 24 px (or >= 18.66 px bold). Text opacity of every ancestor counts.
// A background picture (Foundry's light-theme parchment) counts as its DARKEST pixel (203,201,189): the worst case for
// dark text. A background picture from a module path (a broken var(--background) url, see module.css L-8) counts as
// see-through. Disabled controls are skipped (WCAG exempts them).
const PARCHMENT_DARK = [203, 201, 189, 1];

export function contrast(root, { limit = 60 } = {}) {
  const cv = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const parse = (c) => {
    if (!c || c === "transparent") return [0, 0, 0, 0];
    cv.clearRect(0, 0, 1, 1); cv.fillStyle = "#000"; cv.fillStyle = c; cv.fillRect(0, 0, 1, 1);
    const d = cv.getImageData(0, 0, 1, 1).data;
    const a = d[3] / 255;
    return a ? [d[0], d[1], d[2], a] : [0, 0, 0, 0];
  };
  const over = (top, bot) => {
    const a = top[3] + bot[3] * (1 - top[3]);
    if (!a) return [0, 0, 0, 0];
    return [0, 1, 2].map((i) => (top[i] * top[3] + bot[i] * bot[3] * (1 - top[3])) / a).concat(a);
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
  };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const bgOf = (el) => {
    const layers = [];
    for (let e = el; e; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (/url\(/.test(cs.backgroundImage) && !/\/modules\//.test(cs.backgroundImage)) { layers.push(PARCHMENT_DARK); break; }
      const c = parse(cs.backgroundColor);
      if (c[3] > 0) layers.push(c);
      if (c[3] >= 0.999) break;
    }
    let bg = [255, 255, 255, 1];
    for (let i = layers.length - 1; i >= 0; i--) bg = over(layers[i], bg);
    return bg;
  };
  const opac = (el) => { let o = 1; for (let e = el; e && e !== document.body; e = e.parentElement) o *= Number(getComputedStyle(e).opacity); return o; };
  const out = [];
  const seen = new Set();
  for (const el of root.querySelectorAll("*")) {
    const tag = el.tagName;
    if (["SCRIPT", "STYLE", "OPTION"].includes(tag)) continue;
    const field = ["INPUT", "SELECT", "TEXTAREA"].includes(tag) && !["checkbox", "radio", "hidden", "range", "color"].includes(el.type);
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
    if (!own && !field) continue;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest("[hidden]")) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none") continue;
    if (el.disabled || el.closest(":disabled")) continue;
    const fg0 = parse(cs.color);
    const bg = bgOf(el);
    const fg = over([fg0[0], fg0[1], fg0[2], fg0[3] * opac(el)], bg);
    const rt = ratio(fg, bg);
    const px = parseFloat(cs.fontSize), bold = Number(cs.fontWeight) >= 700;
    const need = px >= 24 || (bold && px >= 18.66) ? 3 : 4.5;
    if (rt >= need) continue;
    const text = (field ? (el.value || el.selectedOptions?.[0]?.textContent || el.placeholder || "") : el.textContent).trim().replace(/\s+/g, " ").slice(0, 40);
    const key = `${el.className}|${text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(`${Math.round(rt * 100) / 100} ${px}px op${Math.round(opac(el) * 100) / 100} <${tag} ${String(el.className).slice(0, 40)}> ${text} | ${cs.color} on ${bg.slice(0, 3).map(Math.round).join(",")}`);
  }
  return { n: out.length, fails: out.slice(0, limit) };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const closeAll = async () => {
  for (const a of [...foundry.applications.instances.values()]) if (/aiimg/.test(a.element?.className ?? "")) await a.close({ discard: true }).catch(() => {});
};

/** Generate dialog (portrait + token), hub (every section), Pracownia (three views), Gotowość board; TH workshop if `actor`. */
export async function auditAll({ actorName = "Atom Eve" } = {}) {
  const out = {};
  const actor = game.actors.getName(actorName) ?? game.actors.contents[0];
  const { GenerateDialog } = await import("../scripts/generate-dialog.mjs");
  for (const t of ["portrait", "token"]) {
    const d = GenerateDialog.open(actor, { target: t }); await wait(1500);
    d.element.querySelectorAll("details").forEach((x) => { x.open = true; }); await wait(200);
    out[`gen-${t}`] = contrast(d.element);
  }
  await closeAll();
  const { HubApp } = await import("../scripts/hub-app.mjs");
  for (const tab of ["start", "budget", "types", "advanced"]) {
    const app = HubApp.open({ tab, extra: true }); await wait(900);
    app.element.querySelectorAll("details").forEach((d) => { d.open = true; });
    out[`hub-${tab}`] = contrast(app.element);
  }
  await closeAll();
  const P = await import("../scripts/workshop/pracownia-app.mjs");
  for (const view of [null, "history", "errors"]) {
    await P.PracowniaApp.open({ view }); await wait(1200);
    const p = [...foundry.applications.instances.values()].find((x) => /pracownia/.test(x.element?.className));
    out[`prac-${view ?? "work"}`] = p ? contrast(p.element) : "none";
  }
  await closeAll();
  await game.modules.get("moinens-ai-gen").api.openReadiness?.(); await wait(3000);
  const b = [...foundry.applications.instances.values()].find((x) => /aiimg-readiness/.test(x.element?.className));
  out.board = b ? contrast(b.element) : "none";
  return out;
}
