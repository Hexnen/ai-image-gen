// node dev/test-fit-window.mjs: the layout-pass window fit (scripts/fit-window.mjs) with a fake DOM.
import assert from "node:assert/strict";
import { fitNow, naturalHeight } from "../scripts/fit-window.mjs";

globalThis.window = { innerHeight: 1000 };
let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log("ok", name); };

/** A scrolling region whose content is `content` px tall, shown in `client` px. */
function region(content, client) {
  const r = { style: {}, clientHeight: client, hidden: false };
  r.getBoundingClientRect = () => ({ height: r.style.height === "auto" ? content : client });
  return r;
}
function app({ height = 640, top = 100, regions = {}, panels = [] } = {}) {
  const a = {
    minimized: false, position: { height, top },
    element: {
      isConnected: true,
      getBoundingClientRect: () => ({ height: a.position.height }),
      querySelector: (sel) => regions[sel] ?? null,
      querySelectorAll: () => panels
    },
    setPosition(p) { Object.assign(a.position, p); }
  };
  return a;
}

t("naturalHeight restores the inline styles", () => {
  const r = region(900, 300); r.style.flex = "1 1 auto";
  assert.equal(naturalHeight(r), 900);
  assert.equal(r.style.flex, "1 1 auto");
  assert.equal(r.style.height, undefined);
});

t("short content shrinks the window (no empty band)", () => {
  const a = app({ regions: { ".list": region(120, 500) } });
  fitNow(a, { scrollers: [".list"], min: 260 });
  assert.equal(a.position.height, 260);   // 640 - 380 = 260 (also the minimum)
});

t("long content grows the window up to the screen and moves it up", () => {
  const a = app({ top: 300, regions: { ".list": region(2000, 500) } });
  fitNow(a, { scrollers: [".list"] });
  assert.equal(a.position.height, 1000 - 32);
  assert.equal(a.position.top, 16);
});

t("growOnly never shrinks", () => {
  const a = app({ regions: { ".list": region(100, 500) } });
  fitNow(a, { scrollers: [".list"], growOnly: true });
  assert.equal(a.position.height, 640);
});

t("a hand-resized window keeps its size unless forced", () => {
  const r = region(300, 500);
  const a = app({ regions: { ".list": r } });
  fitNow(a, { scrollers: [".list"] });          // 640 - 200 = 440
  assert.equal(a.position.height, 440);
  a.position.height = 700;                      // the GM drags the corner
  r.clientHeight = 760;
  fitNow(a, { scrollers: [".list"] });
  assert.equal(a.position.height, 700);
  fitNow(a, { scrollers: [".list"], force: true });
  assert.equal(a.position.height, 260);   // 700 - 460, held at the minimum
});

t("panels: sized for the tallest panel, hidden state restored", () => {
  const r = region(0, 400);
  const p1 = { hidden: false }, p2 = { hidden: true };
  r.getBoundingClientRect = () => ({ height: r.style.height === "auto" ? (p2.hidden ? 200 : 600) : 400 });
  const a = app({ regions: { ".main": r }, panels: [p1, p2] });
  fitNow(a, { scrollers: [".main"], panels: ".panel" });
  assert.equal(a.position.height, 840);
  assert.deepEqual([p1.hidden, p2.hidden], [false, true]);
});

t("no regions or minimized: nothing happens", () => {
  const a = app();
  fitNow(a, { scrollers: [".none"] });
  assert.equal(a.position.height, 640);
  const b = app({ regions: { ".list": region(100, 500) } }); b.minimized = true;
  fitNow(b, { scrollers: [".list"] });
  assert.equal(b.position.height, 640);
});

console.log(`fit-window: ${pass} passed`);
