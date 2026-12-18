// Portability (wave 9, round 5): a picture stored as a full URL (S3, Forge, external host) is loaded from that URL;
// a Data path goes through the server's route prefix.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { routeUrl } from "../scripts/route.mjs";

globalThis.foundry = { utils: { getRoute: (p) => ["", "vtt", p.replace(/^\/+|\/+$/g, "")].join("/") } };
for (const url of ["https://bucket.example/worlds/w/a.webp", "http://x/a.png", "//cdn.example/a.png", "data:image/png;base64,AA==", "blob:https://x/1"])
  assert.equal(routeUrl(url), url);
assert.equal(routeUrl("worlds/w/a.webp"), "/vtt/worlds/w/a.webp");
assert.equal(routeUrl("/icons/svg/d20.svg"), "/vtt/icons/svg/d20.svg");

// no call site may hand a stored picture path to getRoute() unguarded again
const scripts = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "scripts");
const STORED = /getRoute\??\.?\(\s*(?:String\()?(?:doc\.img|this\.doc\.img|c\.path|c\.tile|cr\.template|this\.figure\.cutout|this\.path|src\)|path[).])/;
const bad = [];
for (const f of readdirSync(scripts, { recursive: true }).map(String)) {
  if (!f.endsWith(".mjs") || f.startsWith("shared")) continue;
  readFileSync(path.join(scripts, f), "utf8").split("\n").forEach((line, i) => {
    if (STORED.test(line) && !/\^\(https\?|test\(p\)|test\(path\)|test\(src\)/.test(line) && !f.endsWith("key-store.mjs")) bad.push(`${f}:${i + 1}`);
  });
}
assert.deepEqual(bad, []);
console.log("route urls: ok");
