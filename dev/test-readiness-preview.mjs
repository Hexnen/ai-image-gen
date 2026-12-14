// The hover preview's placement (scripts/readiness/hover-preview.mjs): beside the thumbnail, inside the screen.
import assert from "node:assert/strict";
import { placePreview } from "../scripts/readiness/hover-preview.mjs";

let passed = 0;
const test = (name, fn) => { fn(); passed++; };
const rect = (left, top, size = 72) => ({ left, top, right: left + size, bottom: top + size });
const view = { w: 1280, h: 720 };
const inside = (p) => p.x >= 0 && p.y >= 0 && p.x + p.w + 12 <= view.w && p.y + p.h + 30 <= view.h;
const clearOf = (p, a) => p.x >= a.right || p.x + p.w + 12 <= a.left;

test("every corner and side: inside the screen and never over the thumbnail", () => {
  for (const left of [0, 100, 600, 1100, 1208]) for (const top of [0, 300, 648]) {
    for (const natural of [{ w: 1024, h: 1024 }, { w: 2048, h: 512 }, { w: 600, h: 1800 }]) {
      const a = rect(left, top), p = placePreview(a, natural, view);
      assert.ok(inside(p), JSON.stringify({ left, top, natural, p }));
      assert.ok(clearOf(p, a), JSON.stringify({ left, top, natural, p }));
    }
  }
});

test("the picture keeps its shape and is not blown up", () => {
  const p = placePreview(rect(100, 100), { w: 200, h: 100 }, view);
  assert.deepEqual([p.w, p.h], [200, 100]);
  const big = placePreview(rect(100, 100), { w: 3000, h: 1000 }, view);
  assert.equal(big.w, 520);
  assert.ok(Math.abs(big.w / big.h - 3) < 0.02);
});

test("a picture with no size yet still gets a box inside the screen", () => {
  assert.ok(inside(placePreview(rect(640, 360), { w: 0, h: 0 }, view)));
});

console.log(`${passed} passed`);
