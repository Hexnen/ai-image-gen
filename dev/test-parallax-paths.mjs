// Bug 2026-11-29 ("Pokaż paralaksę" -> HTTP 404 in the parallax window): the window got the raw `actor.img` / FilePicker
// path (URL-encoded: `Bohater%20%C5%BC.webp`) and the loader encoded it a second time (`%2520`). The window now turns the
// image into the decoded key first (parallax-load `imagePathKey`); keys from the depth index stay as they are.
// Pure Node. Run from the module folder: node dev/test-parallax-paths.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let prefix = "";
globalThis.foundry = { utils: { getRoute: (p) => `/${prefix ? `${prefix}/` : ""}${String(p).replace(/^\/+/, "")}` } };
const { fetchUrl, imagePathKey } = await import("../scripts/parallax/parallax-load.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// the URL the server answers 200 for (verified with curl on a lane server: the %2520 form is a 404)
const WORLD_URL = "/worlds/invincible/portrety/Bohater%20%C5%BC%C3%B3%C5%82%C4%87%201.webp";
const MODULE_URL = "/modules/moinens-ai-gen/assets/Pan%20%C5%81ukasz.png";

await test("already-encoded document path (world folder): fetched once-encoded, never %25", () => {
  const raw = "worlds/invincible/portrety/Bohater%20%C5%BC%C3%B3%C5%82%C4%87%201.webp";
  assert.equal(imagePathKey(raw), "worlds/invincible/portrety/Bohater żółć 1.webp");
  assert.equal(fetchUrl(imagePathKey(raw)), WORLD_URL);
  assert.doesNotMatch(fetchUrl(imagePathKey(raw)), /%25/);
});

await test("already-encoded path in a module folder", () => {
  assert.equal(fetchUrl(imagePathKey("modules/moinens-ai-gen/assets/Pan%20%C5%81ukasz.png")), MODULE_URL);
});

await test("plain (decoded) path with spaces and Polish letters: same URL", () => {
  assert.equal(fetchUrl(imagePathKey("worlds/invincible/portrety/Bohater żółć 1.webp")), WORLD_URL);
  assert.equal(fetchUrl(imagePathKey("/modules/moinens-ai-gen/assets/Pan Łukasz.png")), MODULE_URL);
});

await test("ASCII path, query and leading slash: unchanged behaviour", () => {
  assert.equal(fetchUrl(imagePathKey("worlds/invincible/a.webp")), "/worlds/invincible/a.webp");
  assert.equal(fetchUrl(imagePathKey("/worlds/invincible/a.webp?x=1")), "/worlds/invincible/a.webp");
});

await test("a file literally named with % / # in it survives (decoded exactly once)", () => {
  // FilePicker stores `a%2520b #1.webp` for the file `a%20b #1.webp`
  assert.equal(fetchUrl(imagePathKey("worlds/x/a%2520b%20%231.webp")), "/worlds/x/a%2520b%20%231.webp");
  assert.equal(fetchUrl(imagePathKey("worlds/x/100%.webp")), "/worlds/x/100%25.webp");
});

await test("route prefix (Foundry behind /foundry) and same-origin absolute URL", () => {
  prefix = "foundry";
  globalThis.location = { origin: "http://localhost:30001" };
  try {
    assert.equal(imagePathKey("/foundry/worlds/x/Bohater%20%C5%BC.webp"), "worlds/x/Bohater ż.webp");
    assert.equal(fetchUrl(imagePathKey("/foundry/worlds/x/Bohater%20%C5%BC.webp")), "/foundry/worlds/x/Bohater%20%C5%BC.webp");
    assert.equal(imagePathKey("http://localhost:30001/foundry/worlds/x/a%20b.webp"), "worlds/x/a b.webp");
  } finally { prefix = ""; delete globalThis.location; }
});

await test("data: / blob: / foreign URLs stay as they are", () => {
  assert.equal(imagePathKey("data:image/png;base64,AAAA"), "data:image/png;base64,AAAA");
  assert.equal(imagePathKey("blob:http://x/1"), "blob:http://x/1");
  assert.equal(fetchUrl(imagePathKey("https://cdn.example/a%20b.png")), "https://cdn.example/a%20b.png");
  assert.equal(imagePathKey(""), "");
});

await test("depth keys from the index are NOT decoded again by the loader", () => {
  // a depth map key (already decoded, made by depthPathsFor from the image key)
  assert.equal(fetchUrl("ai-image-gen/_depth/Bohater żółć 1-webp-abc.browser-1_depth.png"),
    "/ai-image-gen/_depth/Bohater%20%C5%BC%C3%B3%C5%82%C4%87%201-webp-abc.browser-1_depth.png");
});

await test("wiring: the window normalises the image path before loading", () => {
  const src = readFileSync(new URL("../scripts/parallax/parallax-app.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{[^}]*imagePathKey[^}]*\} from "\.\/parallax-load\.mjs"/);
  assert.match(src, /img\.path = imagePathKey\(img\.path\)/);
});

console.log(`\n${passed} passed${process.exitCode ? ", FAILURES above" : ""}`);
