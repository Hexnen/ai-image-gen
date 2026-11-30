// D12 (dev/ux-character-flow.md §5.4, §12): the PAID comparison of the cutout roads, ready for the owner to run. NOT run by
// the agent that wrote it (no paid calls without the owner). What it does: 10 portraits in the world's style × 4 roads
//   B-gemini    Nano Banana 2.1 painted on a key colour -> chroma cut (keycut-core keyCutout)
//   B-openai26  GPT Image 2.6 Flare (medium) on a key colour -> chroma cut
//   C-openai25  GPT Image 2.5 Flare (medium) with background "transparent" -> its own alpha (alphaCut)
//   C-openai26  GPT Image 2.6 Flare (medium) with background "transparent" (unverified live: the main question)
// Each picture is saved lossless (PNG passthrough) with its cut next to it; report.json + report.md (a table: picture,
// cut, decision pass / repaired / fallback, the checks) land in Data/ai-image-gen/_keycut-test/<date>/ (Foundry's upload
// refuses .html: D12 lost its report.html; .md and .json are allowed). A road whose provider has no API key is reported
// per road ("no API key for <provider>") in plan() and in both reports instead of being skipped silently.
// The offline rerun of the checks on saved pictures: dev/keycut-d12-rerun.mjs (node). ToonOut is not run here (it needs a page reload after each cut, D26): to
// compare, open a portrait's "Wytnij tło" window on the saved originals.
//
// Cost (table estimates of this module, sync, 1024×1536, 2026-11-30): Nano Banana 2.1 1K ~$0.034, 2.6 Flare medium
// ~$0.044, 2.5 Flare medium ~$0.014 a picture -> ~$0.136 a portrait, ~$1.36 for all 40 (≈ $0.82 with OpenAI quality
// "low"). `plan()` prints the module's own estimate for the type and models before anything is sent.
//
// Use (Foundry console, as the GM, in the world whose style the test should have; a configured actor portrait type):
//   const T = await import("/modules/moinens-ai-gen/dev/keycut-compare.mjs");
//   await T.plan({ typeKey: "invincible.Actor.superhero" });          // free: the list and the estimate
//   await T.run({ typeKey: "invincible.Actor.superhero", yes: true }); // PAID: ~40 pictures
//   options: only: ["B-openai26"] (roads), portraits: 3 (first N), quality: "low"
import { withKeyPrompt, withAlphaPrompt, pickKeyColour, keyCutout, alphaCut } from "../scripts/keycut/keycut-core.mjs";

export const ROADS = Object.freeze([
  { id: "B-gemini", provider: "gemini", model: "gemini-nano-banana-2.1", prep: "key" },
  { id: "B-openai26", provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", prep: "key" },
  { id: "C-openai25", provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", prep: "alpha" },
  { id: "C-openai26", provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", prep: "alpha" }
]);

/** Ten portraits: plain costumes, long loose hair (edges), a cyan costume (the automatic key must avoid it), a glow (soft edges), a cape, a mask. */
export const PORTRAITS = Object.freeze([
  "a young superhero with long loose wavy red hair, yellow and blue costume, confident smile, waist-up portrait",
  "a grizzled veteran hero with a grey beard and a black tactical suit with a red emblem, waist-up portrait",
  "a teenage speedster in a teal and white costume with a lightning emblem, windswept short hair, waist-up portrait",
  "a hulking alien warrior with violet skin and bronze armour, waist-up portrait",
  "a woman with flowing silver hair and a glowing golden energy aura around her hands, white costume, waist-up portrait",
  "a masked vigilante in a dark green hooded costume with a long cape, waist-up portrait",
  "a cheerful hero with curly black hair in a pink and purple costume, waist-up portrait",
  "a cyborg hero with a chrome arm and a cracked helmet visor, orange and grey suit, waist-up portrait",
  "an elderly sorcerer hero with a long white beard and a deep blue robe with stars, waist-up portrait",
  "a winged hero with large white feathered wings and a crimson costume, waist-up portrait"
]);

const api = () => {
  const a = game.modules.get("moinens-ai-gen")?.api;
  if (!a?.generateImage) throw new Error("moinens-ai-gen API not ready");
  if (!game.user?.isGM) throw new Error("GM only");
  return a;
};

/** The roads × portraits of a run with the module's own price estimate (nothing sent). */
export async function plan({ typeKey, only = null, portraits = PORTRAITS.length, quality = null } = {}) {
  api();
  const [{ getConfig, fitConfig }, { estimateInfo }, { getKey }] = await Promise.all([import("../scripts/config-store.mjs"), import("../scripts/generate-flow.mjs"), import("../scripts/settings.mjs")]);
  const base = getConfig(typeKey);
  const roads = ROADS.filter((r) => !only || only.includes(r.id));
  const rows = roads.map((r) => {
    const cfg = fitConfig({ ...base, provider: r.provider, model: r.model, quality: quality ?? r.quality ?? base.quality, width: 1024, height: 1536, transparent: r.prep === "alpha", custom: false, refs: [] });
    let usd = null;
    try { usd = estimateInfo(cfg, 0, "sync").limit; } catch { usd = null; }
    // only whether a key is there (never the key itself)
    let hasKey = false;
    try { hasKey = !!getKey(r.provider); } catch { hasKey = false; }
    const skip = hasKey ? "" : `no API key for ${r.provider}`;
    return { road: r.id, model: r.model, quality: cfg.quality, transparent: cfg.transparent, perPicture: usd, pictures: skip ? 0 : Math.min(portraits, PORTRAITS.length), skip, prep: r.prep };
  });
  const total = rows.reduce((a, r) => a + (r.perPicture ?? 0) * r.pictures, 0);
  console.table(rows.map(({ prep, ...r }) => r));
  for (const r of rows) if (r.skip) console.warn(`keycut-compare: road ${r.road} will NOT run: ${r.skip}`);
  console.log(`keycut-compare: ${rows.reduce((a, r) => a + r.pictures, 0)} pictures, estimated $${total.toFixed(2)} (table estimate)`);
  if (rows.some((r) => r.prep === "alpha" && !r.transparent)) console.warn("a C road's model takes no transparent background in this catalogue");
  return { rows, total };
}

async function pixels(path) {
  const res = await fetch(foundry.utils.getRoute(path), { cache: "no-store" });
  const bmp = await createImageBitmap(await res.blob());
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, 0, 0);
  return { px: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height };
}

async function savePng(rgba, w, h, dir, name) {
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
  const { saveImageBlobEx } = await import("../scripts/save-image.mjs");
  return (await saveImageBlobEx(await c.convertToBlob({ type: "image/png" }), { dir, name, passthrough: true, exactName: true })).path;
}

/** PAID: generate, cut, report. `yes: true` is required. */
export async function run({ typeKey, yes = false, only = null, portraits = PORTRAITS.length, quality = null } = {}) {
  const a = api();
  if (yes !== true) throw new Error("This sends paid requests. Run plan() first, then run({ ..., yes: true }).");
  const { total, rows: planRows } = await plan({ typeKey, only, portraits, quality });
  const skipOf = Object.fromEntries(planRows.map((r) => [r.road, r.skip]));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const dir = `ai-image-gen/_keycut-test/${stamp}`;
  const roads = ROADS.filter((r) => !only || only.includes(r.id));
  const out = { typeKey, at: new Date().toISOString(), estimate: total, spent: 0, skipped: planRows.filter((r) => r.skip).map((r) => ({ road: r.road, why: r.skip })), items: [] };
  for (const [i, desc] of PORTRAITS.slice(0, portraits).entries()) {
    for (const r of roads) {
      const key = pickKeyColour({ text: desc });
      // the same prompt additions as the pipeline: key colour (B) / isolated figure on a transparent background (C)
      const description = r.prep === "key" ? withKeyPrompt(desc, key) : withAlphaPrompt(desc);
      const item = { portrait: i + 1, road: r.id, key: r.prep === "key" ? key : null, description: desc };
      if (skipOf[r.id]) { item.skipped = skipOf[r.id]; out.items.push(item); continue; }
      try {
        const g = await a.generateImage({
          typeKey, description, name: `p${i + 1}-${r.id}`, provider: r.provider, model: r.model, quality: quality ?? r.quality,
          width: 1024, height: 1536, transparent: r.prep === "alpha", output: { passthrough: true }, saveTo: { dir }, caller: "keycut-compare"
        });
        out.spent += g.cost ?? 0;
        item.path = g.path; item.cost = g.cost;
        const { px, w, h } = await pixels(g.path);
        const t0 = performance.now();
        const cut = r.prep === "key" ? keyCutout(px, w, h, { key }) : alphaCut(px, w, h);
        item.ms = Math.round(performance.now() - t0);
        Object.assign(item, { ok: cut.ok, reason: cut.reason, repaired: !!cut.repaired, foundKey: cut.key ?? null, checks: cut.m ?? null, wouldFallBack: !cut.ok });
        if (cut.rgba) item.cut = await savePng(cut.rgba, w, h, dir, `p${i + 1}-${r.id}_cut`);
      } catch (e) { item.error = String(e?.message ?? e); }
      out.items.push(item);
      console.log("keycut-compare", item);
    }
  }
  const FP = foundry.applications.apps.FilePicker.implementation;
  const put = (text, name, type) => FP.upload("data", dir, new File([text], name, { type }), {}, { notify: false }).catch((e) => console.warn(name, e));
  await put(JSON.stringify(out, null, 2), "report.json", "application/json");
  // Foundry's upload takes .md (not .html): a Markdown table, images relative to the report (any Markdown viewer)
  const file = (p) => (p ? p.split("/").pop() : "");
  const verdict = (it) => it.skipped ? `not run: ${it.skipped}` : it.error ? `error: ${it.error}` : it.ok ? (it.repaired ? "repaired" : "pass") : `fallback (ToonOut): ${it.reason}`;
  const md = [`# keycut compare ${out.at}`, "", `type ${typeKey} · spent $${out.spent.toFixed(3)} (estimate $${total.toFixed(2)})`, "",
    ...out.skipped.map((x) => `- road **${x.road}** not run: ${x.why}`), "",
    "| portrait | road | key | decision | ms | $ | picture | cut | checks |", "|---|---|---|---|---|---|---|---|---|",
    ...out.items.map((it) => `| p${it.portrait} | ${it.road} | ${it.key ?? ""} | ${verdict(it)} | ${it.ms ?? ""} | ${(it.cost ?? 0).toFixed(3)} | ${it.path ? `![](${file(it.path)})` : ""} | ${it.cut ? `![](${file(it.cut)})` : ""} | ${it.checks ? Object.entries(it.checks).map(([k, v]) => `${k} ${v}`).join(", ") : ""} |`),
    "", ...PORTRAITS.slice(0, portraits).map((d, i) => `- p${i + 1}: ${d}`)].join(String.fromCharCode(10));
  // .md is in Foundry's text upload list (CONST.TEXT_FILE_EXTENSIONS) [not checked live]; .txt as the fallback
  const okMd = await put(md, "report.md", "text/markdown");
  if (!okMd || okMd.status === "error") await put(md, "report.txt", "text/plain");
  console.log(`keycut-compare: done, spent $${out.spent.toFixed(3)} (estimate $${total.toFixed(2)}); report in ${dir}`);
  return out;
}
