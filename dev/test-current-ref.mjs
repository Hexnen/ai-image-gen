// "Obecny obraz jako wzór" (2026-11-29): the document's current image sent FIRST as the subject, then the type's style
// references, with the image roles said at the start of the prompt. Pure rules + the real flow with mocked fetch
// (fake keys, no network): what each provider would receive (images, order, prompt, background), limits, batch items.
// Run from the module folder: node dev/test-current-ref.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

// ---- minimal Foundry stubs (no network: every fetch is answered here) ----
class Field { constructor(o) { this.o = o; } }
const TYPE = "invincible.Actor.superhero";
const TOKEN_TYPE = `${TYPE}.token`;
const STYLE_REF = "ai-gen/_refs/style-1.png";
let types = {};
const settings = { "apiKey.openai": "sk-test-0000", "apiKey.gemini": "g-test-0000" };
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `http://test.localhost/${p}`, randomID: () => Math.random().toString(36).slice(2, 12), debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }) }
};
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : settings[k]), set: async () => {} },
  user: { isGM: true, id: "gm" }, users: [], system: { id: "invincible" }, i18n: undefined
};
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
globalThis.fromUuid = async () => null;
game.users = []; game.user.update = async () => {};
// the flow's own console noise (log upload / canvas conversion have no Foundry/DOM here) is kept out of the output
const noise = []; console.warn = (...a) => noise.push(a); console.error = (...a) => noise.push(a);

const cur = await import("../scripts/current-ref.mjs");
const flow = await import("../scripts/generate-flow.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// distinct tiny PNGs (same 1x1 picture + a trailing marker byte so the bytes tell them apart)
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const png = (mark) => new Blob([PNG, new Uint8Array([mark])], { type: "image/png" });
const SUBJECT = png(1), STYLE = png(2), EXTRA = png(3);
const B64 = Buffer.from(PNG).toString("base64");
const lastByte = async (b) => { const a = new Uint8Array(await b.arrayBuffer()); return a[a.length - 1]; };

function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.endsWith(STYLE_REF)) return new Response(STYLE, { status: 200 }); // the type's style reference from Data
    return new Response(JSON.stringify(respond(u)), { status: 200, headers: { "content-type": "application/json" } });
  };
  return calls;
}
const providerCalls = (calls) => calls.filter((c) => !c.url.startsWith("http://test.localhost/"));
const setType = (cfg) => { types = { [TYPE.replaceAll(".", "|")]: { promptTemplate: "Hero portrait of {description}", refs: [STYLE_REF], ...cfg } }; };
const actor = { documentName: "Actor", type: "superhero", name: "Kid Omni-Man", uuid: "Actor.kid", img: "worlds/x/kid.webp", prototypeToken: { texture: { src: "icons/svg/mystery-man.svg" } } };
const OPENAI_OK = () => ({ data: [{ b64_json: B64 }], usage: { input_tokens: 10, output_tokens: 20, input_tokens_details: { image_tokens: 8, text_tokens: 2 } } });

// ------------------------------------------------------------------ pure rules

await test("problem: empty, default icons, SVG, video; a normal image is fine", () => {
  const d = { defaults: ["icons/svg/mystery-man.svg"] };
  assert.equal(cur.currentImageProblem("", d), "none");
  assert.equal(cur.currentImageProblem(undefined, d), "none");
  assert.equal(cur.currentImageProblem("icons/svg/mystery-man.svg", d), "default");
  assert.equal(cur.currentImageProblem("icons/svg/item-bag.svg"), "default", "any core svg icon");
  assert.equal(cur.currentImageProblem("systems/x/default.png", { defaults: ["systems/x/default.png"] }), "default");
  assert.equal(cur.currentImageProblem("worlds/w/emblem.svg"), "svg");
  assert.equal(cur.currentImageProblem("worlds/w/anim.webm"), "video");
  assert.equal(cur.currentImageProblem("worlds/w/anim.MP4?v=2"), "video");
  assert.equal(cur.currentImageProblem("worlds/w/kid.webp?123"), "");
  assert.equal(cur.currentImageProblem("https://cdn.example/x.png"), "");
});

await test("sources: own slot first, then the other one; both = portrait first; items = their image", () => {
  const tok = { texture: { src: "worlds/x/placed.webp" } };
  const a = { ...actor, prototypeToken: { texture: { src: "worlds/x/proto.webp" } } };
  assert.deepEqual(cur.currentImageSources(a, "portrait").map((s) => s.src), ["worlds/x/kid.webp", "", "worlds/x/proto.webp"]);
  // B2 (2026-11-30): the portrait first for a token run too (the token is the old picture)
  assert.deepEqual(cur.currentImageSources(a, "token", tok).map((s) => s.src), ["worlds/x/kid.webp", "worlds/x/placed.webp", "worlds/x/proto.webp"]);
  assert.deepEqual(cur.currentImageSources(a, "both", tok).map((s) => s.slot), ["portrait", "token", "token"]);
  assert.deepEqual(cur.currentImageSources({ documentName: "Item", img: "i.png" }, "portrait"), [{ src: "i.png", slot: "portrait" }]);
});

await test("pick: a token run whose token is the default icon uses the portrait (Kid Omni-Man case)", () => {
  const p = cur.pickCurrentImage(actor, "token", { defaults: ["icons/svg/mystery-man.svg"] });
  assert.deepEqual(p, { src: "worlds/x/kid.webp", slot: "portrait", problem: "" });
});

await test("pick: nothing usable says why for the run's own slot", () => {
  const a = { ...actor, img: "icons/svg/mystery-man.svg" };
  assert.deepEqual(cur.pickCurrentImage(a, "portrait"), { src: "", slot: "portrait", problem: "default" });
  assert.equal(cur.pickCurrentImage({ documentName: "Item", img: "" }, "portrait").problem, "none");
  assert.equal(cur.pickCurrentImage({ documentName: "Item", img: "worlds/a.webm" }, "portrait").problem, "video");
});

await test("subjectPrompt: roles first (image 1 subject, 2..N style), empty prompt stays empty", () => {
  const one = cur.subjectPrompt("Hero portrait of X", 1);
  assert.match(one, /^Image 1 is the subject: redraw this same character\./);
  assert.match(one, /Image 2 is a style reference only/);
  assert.match(one, /Do not copy its art style\./);
  assert.ok(one.endsWith("\n\nHero portrait of X"));
  assert.match(cur.subjectPrompt("p", 3), /Images 2-4 are style references only/);
  assert.match(cur.subjectPrompt("p", 0), /Draw it in the style described below\./);
  assert.equal(cur.subjectPrompt("   ", 2), "   ");
});

// ------------------------------------------------------------------ the flow, mocked providers

await test("OpenAI Teraz: subject FIRST, then the type's style ref, then extras; prompt with roles; background opaque", async () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 });
  const calls = mockFetch(OPENAI_OK);
  const res = await flow.generateCandidates(actor, "a boy hero", { subjectRef: SUBJECT, extraRefs: [EXTRA], typeKey: TYPE });
  assert.equal(res.candidates.length, 1);
  const pc = providerCalls(calls);
  assert.equal(pc.length, 1);
  assert.match(pc[0].url, /\/images\/edits$/);
  const form = pc[0].init.body;
  const imgs = form.getAll("image[]");
  assert.deepEqual(await Promise.all(imgs.map(lastByte)), [1, 2, 3], "subject, style, extra");
  assert.equal(form.get("background"), "opaque");
  const prompt = form.get("prompt");
  assert.match(prompt, /^Image 1 is the subject/);
  assert.match(prompt, /Images 2-3 are style references only/);
  assert.ok(prompt.endsWith("Hero portrait of a boy hero"));
  assert.equal(res.prompt, prompt, "the prompt returned (and shown) is the one sent");
  assert.equal(res.meta.subjectRef, true);
  assert.ok(!JSON.stringify([...form.entries()].filter(([k]) => k !== "image[]")).includes("sk-test"), "no key in the body");
});

await test("OpenAI without the option: unchanged request (no subject, no opaque, plain prompt)", async () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 });
  const calls = mockFetch(OPENAI_OK);
  await flow.generateCandidates(actor, "a boy hero", { typeKey: TYPE });
  const form = providerCalls(calls)[0].init.body;
  assert.deepEqual(await Promise.all(form.getAll("image[]").map(lastByte)), [2]);
  assert.equal(form.get("background"), null);
  assert.equal(form.get("prompt"), "Hero portrait of a boy hero");
});

await test("OpenAI with transparent background: transparent wins, never opaque", async () => {
  setType({ provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", width: 1024, height: 1024, transparent: true });
  const calls = mockFetch(OPENAI_OK);
  await flow.generateCandidates(actor, "x", { subjectRef: SUBJECT, typeKey: TYPE });
  const form = providerCalls(calls)[0].init.body;
  assert.equal(form.get("background"), "transparent");
});

await test("Gemini: subject inline first, style second, then the prompt text with roles", async () => {
  setType({ provider: "gemini", model: "gemini-3.1-flash-image", imageSize: "1K", width: 1024, height: 1024 });
  const calls = mockFetch(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: B64 } }] } }] }));
  await flow.generateCandidates(actor, "a boy hero", { subjectRef: SUBJECT, typeKey: TYPE });
  const pc = providerCalls(calls);
  const body = JSON.parse(pc[0].init.body);
  const parts = body.contents?.[0]?.parts ?? body.input;
  const imgs = parts.filter((p) => p.inline_data || p.type === "image").map((p) => Buffer.from(p.inline_data?.data ?? p.data, "base64"));
  assert.deepEqual(imgs.map((b) => b[b.length - 1]), [1, 2]);
  const text = parts.at(-1).text;
  assert.match(text, /^Image 1 is the subject/);
  assert.match(text, /Image 2 is a style reference only/);
  assert.ok(!JSON.stringify(body).includes("background"), "Gemini gets no background field");
});

await test("limit: the subject counts toward the model's max; refused before any request", async () => {
  setType({ provider: "gemini", model: "gemini-3.1-flash-image", imageSize: "1K", width: 1024, height: 1024 });
  const max = flow.maxRefsFor("gemini", "gemini-3.1-flash-image");
  const extras = Array.from({ length: max - 1 }, (_, i) => png(10 + i)); // type ref + extras = max: fits without subject
  assert.equal(flow.validateRun(flow.effectiveConfig(TYPE), 1, extras), max);
  const calls = mockFetch(() => ({}));
  await assert.rejects(flow.generateCandidates(actor, "x", { subjectRef: SUBJECT, extraRefs: extras, typeKey: TYPE }), (e) => e.code === "too-many-refs");
  assert.equal(providerCalls(calls).length, 0, "nothing sent");
});

await test("cost: the estimate counts the extra input image (never lower than without it)", () => {
  setType({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024 });
  const base = flow.estimateTotalInfo(actor, { typeKey: TYPE, extraRefs: 0 }).cost;
  const withSubject = flow.estimateTotalInfo(actor, { typeKey: TYPE, extraRefs: 1 }).cost;
  assert.ok(withSubject >= base && withSubject > 0, `${withSubject} >= ${base}`);
});

await test("batch: every item carries subject first + opaque; the OpenAI batch line asks for an opaque background", async () => {
  setType({ provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", width: 1024, height: 1024 });
  mockFetch(() => ({}));
  const b = await flow.prepareBatch(actor, "a boy hero", { count: 2, subjectRef: SUBJECT, typeKey: TYPE, targets: [{ uuid: actor.uuid, field: "img", slot: "portrait" }] });
  assert.equal(b.items.length, 2);
  for (const it of b.items) {
    assert.deepEqual(await Promise.all(it.refs.map(lastByte)), [1, 2]);
    assert.equal(it.opaque, true);
    assert.match(it.prompt, /^Image 1 is the subject/);
  }
  const src = fs.readFileSync(new URL("../scripts/batch/openai.mjs", import.meta.url), "utf8");
  assert.match(src, /it\.opaque \? \{ background: "opaque" \}/);
});

await test("sizes: the subject is shrunk as a 'max' reference (512 px), the style ref by the type's purpose", async () => {
  const drawn = [];
  globalThis.createImageBitmap = async () => ({ width: 2048, height: 2048, close() {} });
  globalThis.OffscreenCanvas = class { constructor(w, h) { this.w = w; this.h = h; drawn.push(w); }
    getContext() { return { drawImage() {} }; }
    async convertToBlob({ type }) { return new Blob([new Uint8Array(8)], { type }); } };
  try {
    const cfg = flow.fitTestConfig({ provider: "openai", model: "gpt-image-2.6-flare", refs: [STYLE_REF], refPurpose: "style" });
    const r = await flow.sendableRefs(cfg, [STYLE], [], [], SUBJECT);
    assert.equal(r.refs.length, 2);
    assert.deepEqual(drawn, [512, 304], "subject 512 (max), style 304 (style)");
  } finally { delete globalThis.createImageBitmap; delete globalThis.OffscreenCanvas; }
});

await test("dialog source contract: checkbox row, subject passed to Teraz, Again and Batch, remembered per type", () => {
  const d = fs.readFileSync(new URL("../scripts/generate-dialog.mjs", import.meta.url), "utf8");
  const t = fs.readFileSync(new URL("../templates/generate.hbs", import.meta.url), "utf8");
  assert.match(t, /name="useCurrent"/);
  assert.match(t, /class="aiimg-current-thumb" src="\{\{current\.src\}\}"/);
  assert.equal((d.match(/subjectRef, sheetRef, overrides/g) ?? []).length, 3, "Teraz, Again, Batch");
  assert.match(d, /currentRef: this\.useCurrent/);
  assert.match(d, /this\.useCurrent = !!typePrefs\(key\)\.currentRef;/, "off until chosen, then per type");
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(fs.readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"));
    for (const k of ["Label", "Name", "Tip", "From.portrait", "From.token", "Why.none", "Why.default", "Why.svg", "Why.video", "LoadFailed"]) {
      assert.ok(j[`AIIMG.Gen.Current.${k}`], `${l}: AIIMG.Gen.Current.${k}`);
    }
  }
});

console.log(`\n${passed} passed`);
