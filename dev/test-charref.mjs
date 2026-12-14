// "Karta postaci" (character reference sheet, 2026-11-29): pure rules (charref-core), the sheet run with mocked
// providers and uploads (fake keys, no network: what would be sent, in which order, with which prompt; where it is
// saved; the actor's flag), the sheet as the subject reference of later runs, and source contracts of the UI.
// Run from the module folder: node dev/test-charref.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
const TYPE = "invincible.Actor.superhero";
const STYLE_REF = "ai-gen/_refs/style-1.png";
const TEMPLATE = "ai-gen/_refs/sheet-template.png";
let types = {};
const settings = { "apiKey.openai": "sk-test-0000", "apiKey.gemini": "g-test-0000", optimizeImages: false };
const uploads = [];
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `http://test.localhost/${p}`, randomID: () => Math.random().toString(36).slice(2, 12), debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }), escapeHTML: (s) => s },
  applications: { apps: { FilePicker: { implementation: {
    upload: async (src, dir, file) => { uploads.push({ dir, name: file.name, type: file.type, size: file.size }); return { path: `${dir}/${file.name}` }; },
    createDirectory: async () => {}
  } } } }
};
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : settings[k]), set: async (m, k, v) => { if (k === "imageTypes") types = v; } },
  user: { isGM: true, id: "gm" }, users: [], system: { id: "invincible" }, i18n: undefined
};
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
globalThis.fromUuid = async () => null;
game.users = []; game.user.update = async () => {};
const noise = []; console.warn = (...a) => noise.push(a); console.error = (...a) => noise.push(a);
const fail = (...a) => process.stderr.write(a.map((x) => (x?.stack ?? String(x))).join(" ") + "\n");

const core = await import("../scripts/charref/charref-core.mjs");
const crflow = await import("../scripts/charref/charref-flow.mjs");
const flow = await import("../scripts/generate-flow.mjs");
const cur = await import("../scripts/current-ref.mjs");
const store = await import("../scripts/config-store.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { fail(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const png = (mark) => new Blob([PNG, new Uint8Array([mark])], { type: "image/png" });
const B64 = Buffer.from(PNG).toString("base64");
const lastByte = async (b) => { const a = new Uint8Array(await b.arrayBuffer()); return a[a.length - 1]; };
// every Data path the run may read, with its marker byte
const FILES = { "worlds/x/kid.webp": 1, [STYLE_REF]: 2, "ai-image-gen/_charref/in/cape.png": 3, [TEMPLATE]: 4, "worlds/x/proto.webp": 5, "ai-image-gen/_charref/old-sheet.webp": 6 };

function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    for (const [p, m] of Object.entries(FILES)) if (u === `http://test.localhost/${p}`) return new Response(png(m), { status: 200 });
    if (u.startsWith("http://test.localhost/")) return new Response("nope", { status: 404 });
    return new Response(JSON.stringify(respond(u)), { status: 200, headers: { "content-type": "application/json" } });
  };
  return calls;
}
const providerCalls = (calls) => calls.filter((c) => !c.url.startsWith("http://test.localhost/"));
const OPENAI_OK = () => ({ data: [{ b64_json: B64 }], usage: { input_tokens: 10, output_tokens: 20, input_tokens_details: { image_tokens: 8, text_tokens: 2 } } });
const setType = (cfg, charRef) => { types = { [TYPE.replaceAll(".", "|")]: { promptTemplate: "Hero portrait of {description}", refs: [STYLE_REF], ...cfg, ...(charRef ? { charRef } : {}) } }; };

function makeActor(flag = {}, extra = {}) {
  const a = {
    documentName: "Actor", type: "superhero", name: "Kid Omni-Man", id: "kid0001", uuid: "Actor.kid0001",
    img: "worlds/x/kid.webp", prototypeToken: { texture: { src: "icons/svg/mystery-man.svg" } },
    flags: { "moinens-ai-gen": { charRef: flag } }, updates: [],
    getFlag(m, k) { return this.flags[m]?.[k]; },
    async update(o) { this.updates.push(o); for (const [k, v] of Object.entries(o)) { if (k === "flags.moinens-ai-gen.charRef") this.flags["moinens-ai-gen"].charRef = v; } },
    canUserModify: () => true,
    ...extra
  };
  return a;
}

// ------------------------------------------------------------------ pure rules

await test("settings: defaults, bad aspect, URL template dropped, empty prompt = default", () => {
  const d = core.normalizeCharRefSettings(undefined);
  assert.equal(d.aspect, "landscape");
  assert.equal(d.template, "");
  assert.equal(d.styleRefs, true);
  assert.equal(d.prompt, core.DEFAULT_CHARREF_PROMPT);
  const x = core.normalizeCharRefSettings({ prompt: "  ", aspect: "wide", template: "https://evil.example/a.png", styleRefs: false });
  assert.equal(x.prompt, core.DEFAULT_CHARREF_PROMPT);
  assert.equal(x.aspect, "landscape");
  assert.equal(x.template, "");
  assert.equal(x.styleRefs, false);
  assert.equal(core.normalizeCharRefSettings({ template: "../../etc/x.png" }).template, "");
  assert.equal(core.normalizeCharRefSettings({ template: "worlds/w/t.png", aspect: "portrait" }).template, "worlds/w/t.png");
  assert.deepEqual(core.sheetSize("portrait"), { width: 1024, height: 1536 });
});

await test("settings: sheet send size (default sharp 1536, standard 512, bad value = base / default)", () => {
  assert.equal(core.normalizeCharRefSettings(undefined).sendSize, "sharp");
  assert.equal(core.normalizeCharRefSettings({ sendSize: "standard" }).sendSize, "standard");
  assert.equal(core.normalizeCharRefSettings({ sendSize: "huge" }).sendSize, "sharp");
  assert.equal(core.normalizeCharRefSettings({ sendSize: "huge" }, { sendSize: "standard" }).sendSize, "standard");
  assert.equal(core.sendEdge("standard"), 512);
  assert.equal(core.sendEdge("sharp"), 1536);
  assert.equal(core.sendEdge(undefined), 1536);
});

await test("state: versions newest first, max kept, use / remove (file stays), the one in use moves on", () => {
  let s = core.normalizeState(null);
  assert.deepEqual(s, { path: "", versions: [], inputs: [], usePortrait: true, useToken: false, use: true, notes: "" });
  for (let i = 1; i <= core.MAX_VERSIONS + 2; i++) s = core.addVersion(s, { path: `a/s${i}.webp`, at: i });
  assert.equal(s.versions.length, core.MAX_VERSIONS);
  assert.equal(s.path, `a/s${core.MAX_VERSIONS + 2}.webp`);
  assert.equal(s.versions[0].path, s.path);
  s = core.useVersion(s, "a/s5.webp");
  assert.equal(s.path, "a/s5.webp");
  assert.equal(core.useVersion(s, "a/unknown.webp").path, "a/s5.webp", "only a listed version");
  s = core.removeVersion(s, "a/s5.webp");
  assert.ok(!s.versions.some((v) => v.path === "a/s5.webp"));
  assert.equal(s.path, s.versions[0].path, "the newest left is used");
});

await test("inputs: dedupe, max refused, toggle, remove; bad paths dropped", () => {
  const list = Array.from({ length: core.MAX_EXTERNAL + 2 }, (_, i) => ({ path: `in/${i}.png`, name: `${i}` }));
  const r = core.addInputs({}, [...list, { path: "in/0.png" }, { path: "javascript:alert(1)" }]);
  assert.equal(r.state.inputs.length, core.MAX_EXTERNAL);
  assert.equal(r.refused, 2);
  const t = core.toggleInput(r.state, "in/1.png", false);
  assert.equal(t.inputs.find((i) => i.path === "in/1.png").on, false);
  assert.equal(core.removeInput(t, "in/1.png").inputs.length, core.MAX_EXTERNAL - 1);
});

await test("plan: character first (portrait, token, inputs on), then template, then style; duplicates once", () => {
  const plan = core.planImages({
    portrait: "p.png", token: "t.png",
    inputs: [{ path: "i1.png", on: true }, { path: "i2.png", on: false }, { path: "p.png", on: true }],
    template: "tpl.png", styleRefs: ["s1.png", "s2.png"]
  });
  assert.deepEqual(plan.map((x) => `${x.role}:${x.path}:${x.purpose}`), [
    "subject:p.png:max", "subject:t.png:max", "subject:i1.png:max", "template:tpl.png:detail", "style:s1.png:", "style:s2.png:"
  ]);
  assert.deepEqual(core.roleCounts(plan), { subjects: 3, template: true, styles: 2 });
});

await test("prompt: roles first with the right numbers; no template / no style / single forms; empty stays empty", () => {
  const p = core.charRefPrompt("MAIN", { subjects: 2, template: true, styles: 2 });
  assert.match(p, /^Images 1-2 are the character\. Keep who it is exactly/);
  assert.match(p, /combine them, and where they disagree follow image 1\./);
  assert.match(p, /Image 3 is a layout template only: copy its layout/);
  assert.match(p, /Images 4-5 are style references only/);
  assert.ok(p.endsWith("\n\nMAIN"));
  const one = core.charRefPrompt("MAIN", { subjects: 1, template: false, styles: 1 });
  assert.match(one, /^Image 1 is the character\. Keep who it is exactly: face, build, hair, costume, colours and recognisable features\./);
  assert.match(one, /Image 2 is a style reference only: take the art style, linework, colouring and rendering from it, not its content\./);
  assert.equal(core.charRefPrompt("MAIN", {}), "MAIN");
  assert.equal(core.charRefPrompt("  ", { subjects: 2 }), "  ");
});

await test("blockers: key, prompt, nothing of the character, too many images", () => {
  assert.equal(core.runBlocker({ prompt: "x", subjects: 1, total: 3, max: 16 }), "");
  assert.equal(core.runBlocker({ prompt: "x", subjects: 0, notes: "red cape", total: 1, max: 16 }), "");
  assert.equal(core.runBlocker({ prompt: "x", subjects: 0, notes: " ", total: 1 }), "noSubject");
  assert.equal(core.runBlocker({ prompt: " ", subjects: 1 }), "noPrompt");
  assert.equal(core.runBlocker({ prompt: "x", subjects: 1, total: 10, max: 9 }), "tooMany");
  assert.equal(core.runBlocker({ hasKey: false }), "noKey");
});

await test("subjectPrompt with the sheet: after the current image (style from 3), or alone as image 1", () => {
  const both = cur.subjectPrompt("P", 2, { sheet: true });
  assert.match(both, /^Image 1 is the subject: redraw this same character\./);
  assert.match(both, /Image 2 is a character reference sheet of the same character/);
  assert.match(both, /Images 3-4 are style references only/);
  const sheet = cur.subjectPrompt("P", 1, { current: false, sheet: true });
  assert.match(sheet, /^Image 1 is a character reference sheet of the subject: draw this same character as one picture\./);
  assert.match(sheet, /Image 2 is a style reference only/);
  assert.equal(cur.subjectPrompt("P", 1, { current: false, sheet: false }), "P");
  assert.equal(cur.subjectPrompt("P", 1), cur.subjectPrompt("P", 1, {}), "old callers unchanged");
});

// ------------------------------------------------------------------ config store

await test("config: getConfig gives default charRef; setConfig keeps a sent one and an old save without one", async () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare" });
  assert.equal(store.getConfig(TYPE).charRef.aspect, "landscape");
  await store.setConfig(TYPE, { ...store.getConfig(TYPE), charRef: { prompt: "Sheet of {name}", template: TEMPLATE, aspect: "square", styleRefs: false } });
  assert.deepEqual(store.getConfig(TYPE).charRef, { prompt: "Sheet of {name}", template: TEMPLATE, aspect: "square", styleRefs: false, sendSize: "sharp" });
  const { charRef, ...rest } = store.getConfig(TYPE);
  await store.setConfig(TYPE, rest); // a caller that sends no charRef keeps the saved one
  assert.equal(store.getConfig(TYPE).charRef.template, TEMPLATE);
});

// ------------------------------------------------------------------ the sheet run (mocked provider + upload)

await test("run (OpenAI): portrait, outside image, template, style in that order; roles + main prompt; 1536x1024 opaque; saved + flag", async () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 },
    { prompt: "Character reference sheet of {name}: {description}.", template: TEMPLATE, aspect: "landscape", styleRefs: true });
  const actor = makeActor({ inputs: [{ path: "ai-image-gen/_charref/in/cape.png", name: "cape" }], notes: "red cape", useToken: true });
  const d = crflow.describeRun(actor);
  assert.equal(d.own.token.problem, "default", "the mystery-man token is not sent even with useToken");
  assert.equal(d.blocker, "");
  uploads.length = 0;
  const calls = mockFetch(OPENAI_OK);
  const r = await crflow.runCharRef(actor);
  const pc = providerCalls(calls);
  assert.equal(pc.length, 1, "one request");
  assert.match(pc[0].url, /\/images\/edits$/);
  const form = pc[0].init.body;
  assert.deepEqual(await Promise.all(form.getAll("image[]").map(lastByte)), [1, 3, 4, 2], "portrait, outside image, template, style");
  assert.equal(form.get("size"), "1536x1024");
  assert.equal(form.get("background"), "opaque");
  const prompt = form.get("prompt");
  assert.match(prompt, /^Images 1-2 are the character\./);
  assert.match(prompt, /Image 3 is a layout template only/);
  assert.match(prompt, /Image 4 is a style reference only/);
  assert.ok(prompt.endsWith("Character reference sheet of Kid Omni-Man: red cape."));
  assert.equal(r.prompt, prompt, "the window's prompt is the one sent");
  assert.ok(!JSON.stringify([...form.entries()].filter(([k]) => k !== "image[]")).includes("sk-test"), "no key in the body");
  const saved = uploads.filter((u) => u.dir.includes("_charref")); // (the call log uploads its own files too)
  assert.equal(saved.length, 1);
  assert.equal(saved[0].dir, "ai-image-gen/_charref/invincible/kid-omni-man-kid0001");
  assert.match(r.path, /^ai-image-gen\/_charref\/invincible\/kid-omni-man-kid0001\/kid-omni-man-sheet-/);
  const s = crflow.charRefState(actor);
  assert.equal(s.path, r.path);
  assert.equal(s.versions.length, 1);
  assert.equal(s.notes, "red cape", "the rest of the flag kept");
  assert.equal(crflow.sheetFor(actor), r.path);
});

await test("run: no template, style refs off, portrait off -> only the outside image; Gemini gets no background", async () => {
  setType({ provider: "gemini", model: "gemini-3.1-flash-image", imageSize: "1K", width: 1024, height: 1024 },
    { prompt: "Sheet of {name}", template: "", aspect: "square", styleRefs: false, sendSize: "sharp" });
  const actor = makeActor({ inputs: [{ path: "ai-image-gen/_charref/in/cape.png" }], usePortrait: false });
  const calls = mockFetch(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: B64 } }] } }] }));
  await crflow.runCharRef(actor);
  const body = JSON.parse(providerCalls(calls)[0].init.body);
  const parts = body.contents?.[0]?.parts ?? body.input;
  const imgs = parts.filter((p) => p.inline_data || p.type === "image").map((p) => Buffer.from(p.inline_data?.data ?? p.data, "base64"));
  assert.deepEqual(imgs.map((b) => b[b.length - 1]), [3]);
  assert.match(parts.at(-1).text, /^Image 1 is the character\./);
  assert.ok(!/template|style reference/.test(parts.at(-1).text));
  assert.ok(!JSON.stringify(body).includes("background"));
});

await test("run refused before any request: nothing of the character and no notes; too many images", async () => {
  setType({ provider: "gemini", model: "gemini-3-pro-image", imageSize: "1K" }, { template: TEMPLATE });
  const calls = mockFetch(() => ({}));
  await assert.rejects(crflow.runCharRef(makeActor({ usePortrait: false })), (e) => e.code === "charref-noSubject");
  const max = flow.maxRefsFor("gemini", "gemini-3-pro-image");
  const inputs = Array.from({ length: core.MAX_EXTERNAL }, (_, i) => ({ path: `ai-image-gen/_charref/in/${i}.png` }));
  setType({ provider: "gemini", model: "gemini-3-pro-image", imageSize: "1K", refs: [STYLE_REF, "a/s2.png", "a/s3.png"] }, { template: TEMPLATE });
  const d = crflow.describeRun(makeActor({ inputs }));
  assert.ok(d.plan.length > max, `${d.plan.length} > ${max}`);
  assert.equal(d.blocker, "tooMany");
  await assert.rejects(crflow.runCharRef(makeActor({ inputs })), (e) => e.code === "charref-tooMany");
  assert.equal(providerCalls(calls).length, 0, "nothing sent");
});

await test("run: a player cannot run it", async () => {
  game.user.isGM = false;
  try { await assert.rejects(crflow.runCharRef(makeActor({})), /Only a GM/); }
  finally { game.user.isGM = true; }
});

await test("cost: the window's estimate counts every image of the plan", () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium" }, { template: TEMPLATE });
  const few = crflow.describeRun(makeActor({})).est.limit;
  const more = crflow.describeRun(makeActor({ inputs: [{ path: "a/1.png" }, { path: "a/2.png" }] })).est.limit;
  assert.ok(few > 0 && more >= few, `${more} >= ${few}`);
});

await test("uploadInput: original bytes into <actor>/inputs; non-images refused", async () => {
  uploads.length = 0;
  const p = await crflow.uploadInput(makeActor({}), new File([png(9)], "Ref Art.png", { type: "image/png" }));
  assert.match(p, /^ai-image-gen\/_charref\/invincible\/kid-omni-man-kid0001\/inputs\/ref-art-/);
  assert.equal(uploads.find((u) => u.dir.endsWith("/inputs")).size, PNG.length + 1, "no re-encode");
  await assert.rejects(crflow.uploadInput(makeActor({}), new File(["<svg/>"], "x.png", { type: "image/png" })), /not a PNG, JPEG or WebP/);
});

// ------------------------------------------------------------------ the sheet as the subject of later runs

await test("sheetFor: only actors, only with a sheet and 'use in generation' on", () => {
  assert.equal(crflow.sheetFor(makeActor({ path: "a/s.webp", versions: [{ path: "a/s.webp" }] })), "a/s.webp");
  assert.equal(crflow.sheetFor(makeActor({ path: "a/s.webp", use: false })), "");
  assert.equal(crflow.sheetFor(makeActor({})), "");
  assert.equal(crflow.sheetFor({ documentName: "Item", flags: {} }), "");
});

await test("generate with the sheet: current image, sheet, style in that order; roles in the prompt; opaque; counts toward the max", async () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 });
  const actor = makeActor({});
  const calls = mockFetch(OPENAI_OK);
  const res = await flow.generateCandidates(actor, "a boy hero", { subjectRef: png(1), sheetRef: png(6), typeKey: TYPE });
  const form = providerCalls(calls)[0].init.body;
  assert.deepEqual(await Promise.all(form.getAll("image[]").map(lastByte)), [1, 6, 2]);
  assert.match(form.get("prompt"), /Image 2 is a character reference sheet/);
  assert.match(form.get("prompt"), /Image 3 is a style reference only/);
  assert.equal(form.get("background"), "opaque");
  assert.equal(res.meta.sheetRef, true);
  // the sheet alone (current image off)
  const calls2 = mockFetch(OPENAI_OK);
  await flow.generateCandidates(actor, "a boy hero", { sheetRef: png(6), typeKey: TYPE });
  const f2 = providerCalls(calls2)[0].init.body;
  assert.deepEqual(await Promise.all(f2.getAll("image[]").map(lastByte)), [6, 2]);
  assert.match(f2.get("prompt"), /^Image 1 is a character reference sheet of the subject/);
  assert.equal(f2.get("background"), "opaque");
  // the limit
  const cfg = flow.effectiveConfig(TYPE);
  const max = flow.maxRefsFor(cfg.provider, cfg.model);
  const extras = Array.from({ length: max - 2 }, (_, i) => png(20 + i)); // style ref + extras + subject = max
  assert.equal(flow.validateRun(cfg, 1, extras, png(1)), max);
  assert.throws(() => flow.validateRun(cfg, 1, extras, png(1), png(6)), (e) => e.code === "too-many-refs");
});

await test("batch with the sheet: every item has current, sheet, style + opaque", async () => {
  setType({ provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", width: 1024, height: 1024 });
  mockFetch(() => ({}));
  const b = await flow.prepareBatch(makeActor({}), "x", { count: 2, subjectRef: png(1), sheetRef: png(6), typeKey: TYPE, targets: [{ uuid: "Actor.kid0001", field: "img", slot: "portrait" }] });
  for (const it of b.items) {
    assert.deepEqual(await Promise.all(it.refs.map(lastByte)), [1, 6, 2]);
    assert.equal(it.opaque, true);
    assert.match(it.prompt, /Image 2 is a character reference sheet/);
  }
});

await test("sheet send size: the actor type's setting drives the sheet's longer side (OpenAI); other refs unchanged", async () => {
  const drawn = [];
  globalThis.createImageBitmap = async () => ({ width: 1536, height: 1024, close() {} });
  globalThis.OffscreenCanvas = class { constructor(w, h) { drawn.push(`${w}x${h}`); }
    getContext() { return { drawImage() {} }; }
    async convertToBlob({ type }) { return new Blob([new Uint8Array(8)], { type }); } };
  try {
    const actor = makeActor({});
    setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 });
    assert.equal(flow.sheetSendEdge(actor), 1536, "default sharp");
    const cfg = flow.effectiveConfig(TYPE);
    await flow.sendableRefs(cfg, [png(2)], [], [], png(1), png(6), flow.sheetSendEdge(actor));
    assert.deepEqual(drawn.slice(0, 2), ["512x336", "1536x1024"], "current image 512, sheet 1536 (seen 768x512)");
    setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 }, { sendSize: "standard" });
    assert.equal(flow.sheetSendEdge(actor), 512);
    drawn.length = 0;
    await flow.sendableRefs(cfg, [png(2)], [], [], null, png(6), flow.sheetSendEdge(actor));
    assert.equal(drawn[0], "512x336", "standard = the old 512 subject size");
    assert.equal(flow.sheetSendEdge({ documentName: "Item" }), 1536, "no type: default");
  } finally { delete globalThis.createImageBitmap; delete globalThis.OffscreenCanvas; }
});

// ------------------------------------------------------------------ source contracts (UI)

await test("UI source: menu entry, window, config tab fields, generate dialog row (Teraz, Again, Batch), lang keys", () => {
  const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
  assert.match(read("scripts/portrait-menu-core.mjs"), /id: "charref", order: 15/);
  assert.match(read("scripts/portrait-menu.mjs"), /case "charref": \{ const \{ CharRefApp \} = await import\("\.\/charref\/charref-app\.mjs"\)/);
  const hbs = read("templates/config.hbs");
  for (const n of ["charRef.prompt", "charRef.template", "charRef.aspect", "charRef.styleRefs", "charRef.sendSize"]) assert.ok(hbs.includes(`name="${n}"`), n);
  const app = read("scripts/config-app.mjs");
  assert.match(app, /for \(const k of \["prompt", "template", "aspect", "sendSize"\]\) if \(fd\[`charRef\.\$\{k\}`\] !== undefined\)/);
  const d = read("scripts/generate-dialog.mjs");
  assert.equal((d.match(/subjectRef, sheetRef, overrides/g) ?? []).length, 3, "Teraz, Again, Batch");
  assert.match(d, /this\.useSheet = sheetWanted\(key\);/, "on when a sheet exists");
  assert.match(read("scripts/dialog-prefs.mjs"), /sheetWanted = \(key\) => typePrefs\(key\)\.sheetRef !== false;/, "one rule for the dialog and the board");
  assert.match(read("templates/generate.hbs"), /name="useSheet"/);
  const used = new Set();
  for (const f of ["templates/charref.hbs", "scripts/charref/charref-app.mjs", "templates/config.hbs"]) {
    for (const m of read(f).matchAll(/AIIMG\.(?:CharRef|Gen\.Sheet)\.[A-Za-z.]+/g)) used.add(m[0].replace(/\.$/, ""));
  }
  for (const k of ["noPrompt", "noSubject", "tooMany", "noKey"]) used.add(`AIIMG.CharRef.Block.${k}`);
  for (const k of ["landscape", "square", "portrait"]) used.add(`AIIMG.CharRef.Aspect.${k}`);
  for (const k of Object.keys(core.SEND_SIZES)) used.add(`AIIMG.CharRef.Send.${k}`);
  assert.match(d, /measureRef\(sheetPath, \{ \.\.\.ro, purpose: SUBJECT_PURPOSE, edge: sheetSendEdge\(this\.doc\) \}\)/, "the row measures what is sent");
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${l}.json`));
    for (const k of used) if (!k.endsWith(".Block") && !k.endsWith(".Aspect") && !k.endsWith(".Send")) assert.ok(j[k], `${l}: ${k}`);
    assert.ok(j["AIIMG.PortraitMenu.CharRef"] && j["AIIMG.Tabs.CharRef"]);
  }
});

console.log(`\n${passed} passed`);
