// 2026-12-08 "Mapa ze szkicu": the layout model (scripts/sketch/sketch-layout.mjs), the schematic renderer
// (sketch-render.mjs) and the coordinate mapping / drift measurement (sketch-frame.mjs). No Foundry, no network, no paid
// calls. Run from the module folder: node dev/test-sketch.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Fr = await import("../scripts/sketch/sketch-frame.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-6, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// a 10 x 8 squares scene (100 px squares) with 50 px... Foundry padding: the scene rectangle starts at (250, 200)
const scene = {
  width: 1000, height: 800,
  dimensions: { sceneX: 250, sceneY: 200, sceneWidth: 1000, sceneHeight: 800, size: 100, distance: 5 },
  grid: { size: 100, distance: 5, units: "ft", type: 1 },
  walls: [
    { _id: "w1", c: [250, 200, 1250, 200] },                                   // plain wall (defaults: move/sight NORMAL)
    { _id: "w2", c: [650, 200, 650, 600], move: 20, sight: 20, door: 1 },      // door
    { _id: "w3", c: [250, 600, 650, 600], door: 2 },                           // secret
    { _id: "w4", c: [1250, 200, 1250, 1000], sight: 30, light: 30 },           // window
    { _id: "w5", c: [300, 900, 600, 900], sight: 0, light: 0 },                // low (invisible wall)
    { _id: "w6", c: [300, 950, 600, 950], move: 0, sight: 0, light: 0 },       // sound only: not in the picture
    { _id: "w7", c: [300, 300, 300, 300] },                                    // zero length: ignored
    { _id: "w8", c: [400, 300, 500, 300], levels: ["other"] }                  // another level
  ],
  lights: [
    { _id: "l1", x: 450, y: 400, config: { bright: 10, dim: 20, color: "#ffaa00" } },
    { _id: "l2", x: 900, y: 400, hidden: true, config: { bright: 5, dim: 10 } }
  ],
  drawings: [
    { _id: "d1", x: 300, y: 250, shape: { type: "r", width: 200, height: 100 }, text: "  stół  " },
    { _id: "d2", x: 800, y: 300, shape: { type: "e", width: 150, height: 150 }, text: "studnia", rotation: 0 },
    { _id: "d3", x: 700, y: 650, shape: { type: "p", width: 200, height: 100, points: [0, 0, 200, 0, 100, 100, 0, 0] }, text: "", flags: { "moinens-ai-gen": { sketchObject: { label: "kominek" } } } },
    { _id: "d4", x: 900, y: 700, shape: { type: "r", width: 100, height: 100 }, text: "" },   // a note without a label
    { _id: "d5", x: 300, y: 450, shape: { type: "r", width: 100, height: 100 }, text: "stół", rotation: 45 }
  ],
  tiles: [
    { _id: "t1", x: 1000, y: 700, width: 100, height: 200, flags: { "moinens-ai-gen": { sketchObject: { label: "łóżko" } } } },
    { _id: "t2", x: 1000, y: 300, width: 100, height: 100 }   // ordinary art tile: not a placeholder
  ]
};

await test("layout: walls by kind (door / secret / window / low), sound-only, zero-length and other-level walls left out", () => {
  assert.equal(Ly.wallKind({}), "wall");
  assert.equal(Ly.wallKind({ door: 1 }), "door");
  assert.equal(Ly.wallKind({ door: 2, move: 0 }), "secret");
  assert.equal(Ly.wallKind({ sight: 30 }), "window");
  assert.equal(Ly.wallKind({ sight: 40 }), "window");
  assert.equal(Ly.wallKind({ sight: 0 }), "low");
  assert.equal(Ly.wallKind({ sight: 10 }), "low");
  assert.equal(Ly.wallKind({ move: 0, sight: 20 }), "low");
  assert.equal(Ly.wallKind({ move: 0, sight: 0 }), null);
  const L = Ly.readLayout(scene, { levelId: "main" });
  assert.deepEqual(L.walls.map((w) => [w.id, w.kind]), [["w1", "wall"], ["w2", "door"], ["w3", "secret"], ["w4", "window"], ["w5", "low"]]);
  assert.deepEqual(L.walls[0].a, [250, 200]);
  assert.deepEqual(L.rect, { x: 250, y: 200, w: 1000, h: 800 });
  assert.equal(L.v, Ly.LAYOUT_VERSION);
  const all = Ly.readLayout(scene);   // no level asked: every wall
  assert.ok(all.walls.some((w) => w.id === "w8"));
  assert.deepEqual(Ly.layoutCounts(L), { walls: 1, doors: 1, secret: 1, windows: 1, low: 1, lights: 1, objects: 5, rooms: 0 });
});

await test("layout: lights in px (distance units x size / distance), disabled lights left out", () => {
  const L = Ly.readLayout(scene);
  assert.equal(L.lights.length, 1);
  assert.deepEqual(L.lights[0], { id: "l1", x: 450, y: 400, bright: 200, dim: 400, color: "#ffaa00" });
});

await test("layout: placeholders = labelled drawings (text or flag) + flagged tiles; notes and art tiles left out", () => {
  const L = Ly.readLayout(scene);
  assert.deepEqual(L.objects.map((o) => [o.id, o.source, o.label, o.shape]), [
    ["d1", "Drawing", "stół", "rect"], ["d2", "Drawing", "studnia", "ellipse"], ["d3", "Drawing", "kominek", "polygon"],
    ["d5", "Drawing", "stół", "rect"], ["t1", "Tile", "łóżko", "rect"]
  ]);
  const poly = L.objects.find((o) => o.id === "d3");
  assert.deepEqual(poly.points, [[700, 650], [900, 650], [800, 750], [700, 650]], "polygon points made absolute");
  assert.equal(L.objects.find((o) => o.id === "d5").rotation, 45);
  assert.deepEqual(Ly.labelList(L), ["stół x2", "studnia", "kominek", "łóżko"]);
  // stored (removed) placeholders still belong to the sketch
  const L2 = Ly.readLayout({ ...scene, drawings: [] }, { extraObjects: [{ documentName: "Drawing", data: scene.drawings[0] }] });
  assert.equal(L2.objects.length, 2);
  assert.equal(L2.objects.find((o) => o.label === "stół").stored, true);
  assert.equal(Ly.layoutEmpty({ walls: [], objects: [] }), true);
  assert.equal(Ly.layoutEmpty(L), false);
  const long = Ly.placeholderLabel({ text: "x".repeat(100) }, "Drawing");
  assert.equal(long.length, Ly.LABEL_MAX);
});

await test("builders: wall / light / placeholder data round-trip through readLayout; squares <-> px", () => {
  const fr = Ly.sceneFrame(scene);
  assert.deepEqual(Ly.squaresToPx(fr, 2, 3), [450, 500]);
  assert.deepEqual(Ly.pxToSquares(fr, 450, 500), [2, 3]);
  const spec = {
    walls: [{ a: [0, 0], b: [10, 0] }, { a: [4, 0], b: [5, 0], kind: "door" }, { a: [0, 4], b: [3, 4], kind: "secret" }, { a: [10, 0], b: [10, 8], kind: "window" }, { a: [1, 7], b: [3, 7], kind: "low" }],
    lights: [{ x: 2, y: 2 }],
    objects: [{ label: "stół", x: 1, y: 1, w: 2, h: 1 }, { label: "staw", shape: "ellipse", x: 6, y: 5, w: 3, h: 2, rotation: 30 }, { label: "skała", shape: "polygon", points: [[7, 1], [9, 1], [8, 3]] }]
  };
  const data = Ly.specToData(fr, spec, { units: "squares" });
  assert.deepEqual(data.Wall[0].c, [250, 200, 1250, 200]);
  assert.equal(data.Wall[1].door, 1);
  assert.equal(data.Wall[2].door, 2);
  assert.equal(data.AmbientLight[0].config.bright, 10, "2 squares x 5 ft");
  assert.equal(data.AmbientLight[0].config.dim, 20);
  assert.deepEqual([data.Drawing[0].x, data.Drawing[0].y, data.Drawing[0].shape.width, data.Drawing[0].shape.height], [350, 300, 200, 100]);
  assert.equal(data.Drawing[0].flags["moinens-ai-gen"].sketchObject.label, "stół");
  const back = Ly.readLayout({ ...scene, walls: data.Wall, lights: data.AmbientLight, drawings: data.Drawing, tiles: [] });
  assert.deepEqual(back.walls.map((w) => w.kind), ["wall", "door", "secret", "window", "low"]);
  assert.deepEqual(back.objects.map((o) => [o.label, o.shape]), [["stół", "rect"], ["staw", "ellipse"], ["skała", "polygon"]]);
  assert.deepEqual(back.objects[2].points.slice(0, 3), [[950, 300], [1150, 300], [1050, 500]]);
  assert.equal(back.objects[1].rotation, 30);
  assert.equal(back.lights[0].dim, 400);
  assert.throws(() => Ly.placeholderData({ label: " ", w: 1, h: 1 }), /label/);
  assert.throws(() => Ly.placeholderData({ label: "x", w: 0, h: 1 }), /size/);
  const s = Ly.layoutSummary(back);
  assert.match(s, /^scene 10 x 8 squares \(1 square = 5 ft\)/);
  assert.match(s, /door 4,0 -> 5,0/);
  assert.match(s, /object "stół" rect at 1,1 size 2x1/);
});

await test("mapping: the scene fits the model's picture at ONE scale, centred; toImage / toScene invert each other", () => {
  const f = Fr.planFrame({ rect: { x: 250, y: 200, w: 1000, h: 800 }, outW: 1536, outH: 1024 });   // wider than the scene
  near(f.k, 1024 / 800, 1e-12);
  near(f.ch, 1024, 1e-9); near(f.cw, 1280, 1e-9);
  near(f.ox, 128, 1e-9); near(f.oy, 0, 1e-9);
  assert.deepEqual(Fr.toImage(f, 250, 200), [128, 0]);
  assert.deepEqual(Fr.toImage(f, 1250, 1000), [1408, 1024]);
  for (const [x, y] of [[250, 200], [777, 333], [1250, 1000]]) {
    const [u, v] = Fr.toImage(f, x, y);
    const [X, Y] = Fr.toScene(f, u, v);
    near(X, x, 1e-9); near(Y, y, 1e-9);
  }
  const g = Fr.planFrame({ rect: { x: 0, y: 0, w: 1000, h: 3000 }, outW: 1024, outH: 1536 });   // taller than the picture
  near(g.k, 1536 / 3000, 1e-12); near(g.ox, (1024 - 512) / 2, 1e-9); near(g.oy, 0, 1e-9);
  assert.throws(() => Fr.planFrame({ rect: { x: 0, y: 0, w: 0, h: 10 }, outW: 10, outH: 10 }));
});

await test("mapping: crop back from a result of the asked size, of twice the size, of another aspect (stretched)", () => {
  const f = Fr.planFrame({ rect: { x: 250, y: 200, w: 1000, h: 800 }, outW: 1536, outH: 1024 });
  const c1 = Fr.cropRect(f, 1536, 1024);
  assert.deepEqual([c1.sx, c1.sy, c1.sw, c1.sh, c1.stretched], [128, 0, 1280, 1024, false]);
  const c2 = Fr.cropRect(f, 3072, 2048);
  assert.deepEqual([c2.sx, c2.sy, c2.sw, c2.sh, c2.stretched], [256, 0, 2560, 2048, false]);
  // a wall end at scene (650, 600) is at the same relative place in the crop as in the scene
  const [u, v] = Fr.toImage(f, 650, 600);
  near((u * c2.sX - c2.sx) / c2.sw, (650 - 250) / 1000, 1e-9);
  near((v * c2.sY - c2.sy) / c2.sh, (600 - 200) / 800, 1e-9);
  const c3 = Fr.cropRect(f, 1024, 1024);
  assert.equal(c3.stretched, true);
  const s1 = Fr.paintedSize(f, c2, 8192);
  assert.deepEqual([s1.width, s1.height], [2560, 2048]);
  near(s1.width / s1.height, 1000 / 800, 1e-9, "the painted map has the scene's exact proportions");
  const s2 = Fr.paintedSize(f, c2, 1000);
  assert.deepEqual([s2.width, s2.height], [1000, 800]);
});

// ---------- schematic ----------
const L = Ly.readLayout(scene, { levelId: "main" });
const F0 = Fr.planFrame({ rect: L.rect, outW: 1536, outH: 1024 });

await test("schematic: padding, floor, clip, grid lines per square, walls before doors, labels last; sizes from the square", () => {
  const { ops, square, sizes } = Rn.schematicOps(L, F0);
  near(square, 100 * F0.k, 1e-9);
  assert.deepEqual(ops[0], { op: "rect", x: 0, y: 0, w: 1536, h: 1024, fill: Rn.COLORS.pad });
  assert.equal(ops[1].fill, Rn.COLORS.floor);
  assert.equal(ops[2].op, "clip");
  assert.equal(ops.at(-1).op, "unclip");
  const grid = ops.filter((o) => o.grid);
  assert.equal(grid.length, 11 + 9, "10 x 8 squares: 11 vertical + 9 horizontal lines");
  near(sizes.wall, Math.max(6, square * 0.2), 1e-9);
  assert.ok(sizes.wallEdge < sizes.wall / 4 && sizes.low < sizes.wall);
  const idx = (pred) => ops.findIndex(pred);
  const wallI = idx((o) => o.op === "line" && o.color === Rn.COLORS.wall && o.kind === "wall");
  const doorI = idx((o) => o.op === "line" && o.color === Rn.COLORS.door);
  const textI = idx((o) => o.op === "text");
  const shapeI = idx((o) => o.op === "shape");
  assert.ok(shapeI < wallI && wallI < doorI && doorI < textI, "shapes, then walls, then doors, then labels");
  // the wall w1 runs along the top edge of the scene in the picture
  const w1 = ops[wallI];
  assert.deepEqual([w1.a, w1.b], [Fr.toImage(F0, 250, 200), Fr.toImage(F0, 1250, 200)]);
  // secret door: plain wall for the painter (face + core, no mark); the agent's view adds the purple dashes
  const faces = ops.filter((o) => o.op === "line" && o.kind === "wall" && !o.core), cores = ops.filter((o) => o.op === "line" && o.kind === "wall" && o.core);
  assert.equal(faces.length, 2, "wall + secret"); assert.equal(cores.length, 2);
  assert.ok(faces.every((f) => f.color === Rn.COLORS.wall && f.width === sizes.wall) && cores.every((c) => c.color === Rn.COLORS.wallCore && c.width < sizes.wall));
  assert.ok(ops.indexOf(cores[0]) > ops.indexOf(faces.at(-1)), "every face before every core: joined walls merge into one band");
  assert.ok(!ops.some((o) => o.color === Rn.COLORS.secret), "the painter never sees a secret door");
  assert.ok(Rn.schematicOps(L, F0, { secrets: true }).ops.some((o) => o.color === Rn.COLORS.secret && o.dash));
  assert.equal(ops.filter((o) => o.op === "circle").length, 1);
  const labels = ops.filter((o) => o.op === "text").map((o) => o.text);
  // in the content order (sketch-layout canonicalLayout), never the scene's document order
  assert.deepEqual([...labels].sort(), ["kominek", "studnia", "stół", "stół", "łóżko"]);
  assert.deepEqual(labels, Ly.canonicalLayout(L).objects.map((o) => o.label));
  const rot = ops.find((o) => o.op === "shape" && o.id === "d5");
  assert.equal(rot.rotation, 45);
  const [cx, cy] = Fr.toImage(F0, 350, 500);
  near(rot.cx, cx, 1e-9); near(rot.cy, cy, 1e-9);
});

await test("schematic: options (no grid, no lights; the drift reference = the painter's schematic without words, ruler, lights); no grid on a gridless scene", () => {
  const a = Rn.schematicOps(L, F0, { grid: false, lights: false }).ops;
  assert.equal(a.filter((o) => o.grid).length, 0);
  assert.equal(a.filter((o) => o.op === "circle").length, 0);
  // v4 drift reference (2026-12-09): everything the painter paints where it is drawn, nothing it never paints there
  const paint = Rn.schematicOps(L, F0, { ...Rn.RENDER_DEFAULTS, grid: Rn.PAINT_GRID }).ops, w = Rn.schematicOps(L, F0, Rn.DRIFT_REF).ops;
  assert.ok(paint.some((o) => o.op === "text") && paint.some((o) => o.grid) && paint.some((o) => o.op === "circle"), "the painter's schematic has words, ruler, lights");
  assert.ok(!w.some((o) => o.op === "text" || o.grid || o.op === "circle"), "the reference has none");
  const same = (o) => JSON.stringify(o);
  assert.deepEqual(w.map(same), paint.filter((o) => !(o.op === "text" || o.grid || o.op === "circle")).map(same), "the rest is the painter's schematic op for op");
  const gl = Rn.schematicOps({ ...L, grid: { ...L.grid, type: 0 } }, F0).ops;
  assert.equal(gl.filter((o) => o.grid).length, 0);
});

await test("paintOps: every op reaches the context (recording stub); a long label shrinks to its width, not below minPx", () => {
  const calls = [];
  let font = "";
  const ctx = new Proxy({}, {
    get: (t, k) => {
      if (k === "measureText") return (s) => ({ width: s.length * (parseInt(font.match(/(\d+)px/)?.[1] ?? "10", 10) * 0.6) });
      if (k in t) return t[k];
      return (...a) => { calls.push([k, ...a]); };
    },
    set: (t, k, v) => { if (k === "font") font = v; t[k] = v; calls.push([`=${String(k)}`, v]); return true; }
  });
  const { ops } = Rn.schematicOps(L, F0);
  Rn.paintOps(ctx, ops);
  assert.equal(calls.filter((c) => c[0] === "fillRect").length, 2);
  assert.equal(calls.filter((c) => c[0] === "fillText").length, 5);
  assert.equal(calls.filter((c) => c[0] === "ellipse").length, 1);
  assert.equal(calls.filter((c) => c[0] === "clip").length, 1);
  const long = { op: "text", text: "bardzo długa nazwa obiektu", cx: 0, cy: 0, maxW: 60, px: 30, minPx: 9, color: "#000" };
  calls.length = 0;
  Rn.paintOps(ctx, [long]);
  const fonts = calls.filter((c) => c[0] === "=font").map((c) => parseInt(c[1].match(/(\d+)px/)[1], 10));
  assert.equal(fonts[0], 30);
  assert.ok(fonts.at(-1) < 30 && fonts.at(-1) >= 9, String(fonts));
});

await test("schematic v3: openings in a cut of the wall band (floor, two jambs, a slab or three thin lines), fences as double lines, neutral greys", () => {
  const lay = { rect: { x: 0, y: 0, w: 1000, h: 1000 }, grid: { size: 100, type: 1, distance: 5 }, objects: [], lights: [], rooms: [], walls: [
    { kind: "wall", a: [0, 0], b: [1000, 0] }, { kind: "door", a: [200, 0], b: [300, 0] }, { kind: "gate", a: [400, 1000], b: [800, 1000] },
    { kind: "window", a: [1000, 200], b: [1000, 300] }, { kind: "low", a: [0, 1000], b: [400, 1000] }] };
  const f = Fr.planFrame({ rect: lay.rect, outW: 1000, outH: 1000 });
  const { ops, sizes } = Rn.schematicOps(lay, f, { grid: false });
  const cuts = ops.filter((o) => o.cut), jambs = ops.filter((o) => o.jamb);
  assert.equal(cuts.length, 3); assert.equal(jambs.length, 6, "two jambs per opening");
  assert.ok(cuts.every((c) => c.color === Rn.COLORS.floor && c.width > sizes.wall), "the cut clears the whole band");
  const glass = ops.filter((o) => o.kind === "window" && !o.cut);
  assert.equal(glass.length, 3, "a window = three thin lines");
  const slabs = ops.filter((o) => (o.kind === "door" || o.kind === "gate") && !o.cut && !o.outline);
  assert.equal(slabs.length, 2);
  assert.ok(slabs.every((s) => s.color === Rn.COLORS.door && s.width < sizes.wall));
  assert.ok(ops.filter((o) => o.hatch).length >= 4, "door slabs are hatched across");
  assert.ok(ops.indexOf(cuts[0]) > ops.findLastIndex((o) => o.kind === "wall"), "openings over the walls");
  assert.equal(ops.filter((o) => o.seam).length, 1, "a 4-square gate: 2 leaves, 1 seam");
  const low = ops.filter((o) => o.kind === "low");
  assert.equal(low.length, 2); assert.ok(low[1].core && low[1].width < low[0].width, "a fence: dark faces, light core");
  // no saturated marker colour in the painter's picture (only the light dots, the grid ruler and the thin object outline carry hue)
  const sat = (hex) => { const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return Math.max(r, g, b) - Math.min(r, g, b); };
  for (const k of ["wall", "wallCore", "door", "seam", "window", "low", "objFill"]) assert.ok(sat(Rn.COLORS[k]) <= 8, k);
  for (const s of [...Rn.STACK_SHADES.object, ...Rn.STACK_SHADES.floor]) assert.ok(sat(s) <= 45, s);
});

await test("prompt: the legend names the schematic's marks; {description} = GM words + scale + labels; plain ASCII template", () => {
  const p = Rn.SKETCH_PROMPT;
  for (const w of ["outlined grey band is a WALL", "light hatched slab between two short cross lines is a CLOSED DOOR", "three thin parallel lines is a CLOSED WINDOW", "thin dark double line is a LOW WALL", "thin blue outline and a word are objects", "yellow dots", "short magenta ticks along the edges of the plan", "no ruler ticks", "grey border", "no words", "{description}"]) assert.ok(p.includes(w), w);
  assert.ok(!/purple|orange|light-blue/.test(p), "no legend colour the painter never sees");
  assert.ok(/^[\x20-\x7e]+$/.test(p));
  const d = Rn.sketchDescription({ gm: "karczma w lesie. ", labels: ["stół x2", "łóżko"], grid: { distance: 5, units: "ft" } });
  assert.equal(d, "The place: karczma w lesie. One grid square is 5 ft. Words written on the plan (paint these things, never the words): stół x2, łóżko.");
  assert.equal(Rn.sketchDescription({}), "");
  assert.match(Rn.SKETCH_TYPE_KEY, /^moinens-ai-gen\.[A-Za-z0-9_-]+$/);
});

// ---------- drift: a tiny rasteriser draws the walls; the "painted" picture is the same walls, shifted and re-toned ----------
function raster(w, h, walls, { dx = 0, dy = 0, floor = 255, ink = 0, noise = 0, seed = 1 } = {}) {
  const px = new Uint8ClampedArray(w * h * 4);
  let s = seed;
  const rnd = () => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let on = false;
    for (const { a, b, t } of walls) {
      const X = x - dx, Y = y - dy, vx = b[0] - a[0], vy = b[1] - a[1];
      const k = Math.max(0, Math.min(1, ((X - a[0]) * vx + (Y - a[1]) * vy) / (vx * vx + vy * vy)));
      if (Math.hypot(X - a[0] - k * vx, Y - a[1] - k * vy) <= t / 2) { on = true; break; }
    }
    const v = (on ? ink : floor) + (noise ? (rnd() - 0.5) * noise : 0);
    const i = (y * w + x) * 4;
    px[i] = px[i + 1] = px[i + 2] = v; px[i + 3] = 255;
  }
  return px;
}

await test("drift: a painted picture shifted by (+6, -4) px is found; an unshifted one is left alone", () => {
  const w = 320, h = 240;
  const walls = [{ a: [20, 20], b: [300, 20], t: 6 }, { a: [20, 20], b: [20, 220], t: 6 }, { a: [160, 20], b: [160, 150], t: 6 }, { a: [60, 150], b: [260, 150], t: 6 }, { a: [300, 20], b: [300, 220], t: 6 }];
  const ref = raster(w, h, walls);
  const painted = raster(w, h, walls.map((x) => ({ ...x, t: 9 })), { dx: 6, dy: -4, floor: 150, ink: 60, noise: 30 });
  const d = Fr.measureDrift(ref, painted, w, h, { square: 24 });   // walls a quarter square thick, as in the schematic
  assert.equal(d.used, true, JSON.stringify(d));
  // drift v2 (2026-12-08) measures to half a pixel on blurred edges: within a pixel
  assert.ok(Math.abs(d.dx - 6) <= 1 && Math.abs(d.dy + 4) <= 1 && Math.abs(d.scale - 1) < 0.01, JSON.stringify(d));
  const still = raster(w, h, walls.map((x) => ({ ...x, t: 9 })), { floor: 170, ink: 40, noise: 30, seed: 7 });
  const z = Fr.measureDrift(ref, still, w, h, { square: 24 });
  assert.ok(Math.abs(z.dx) <= 0.5 && Math.abs(z.dy) <= 0.5 && z.used === false, JSON.stringify(z));
});

await test("wiring: type registered with the sketch prompt, api.sketch, footer button, setSource exported, both languages", () => {
  const entry = src("scripts/sketch/sketch-entry.mjs");
  assert.match(entry, /registerImageType\(\{\s*key: SKETCH_TYPE_KEY/);
  assert.match(entry, /promptTemplate: SKETCH_PROMPT/);
  assert.match(src("scripts/module.mjs"), /registerSketch\(api\)/);
  assert.match(src("scripts/scene/scene-buttons.mjs"), /id: "sketch"/);
  assert.match(src("scripts/upscale/upscale-flow.mjs"), /export async function setSource/);
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const used = new Set([...src("scripts/sketch/sketch-app.mjs").matchAll(/"(AIIMG\.Sketch\.[A-Za-z.]+)"/g)].map((m) => m[1]));
  for (const m of ["remove", "hide", "keep"]) used.add(`AIIMG.Sketch.After.${m}`);
  for (const c of ["empty", "totm", "noScene", "noKey", "noResult"]) used.add(`AIIMG.Sketch.Err.${c}`);
  used.add("AIIMG.Sketch.Button"); used.add("AIIMG.Sketch.TypeLabel"); used.add("AIIMG.Sketch.Title");
  for (const k of used) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  // the flow never calls a paid API in a test: its generator is replaceable
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /sketchTestHooks\.generate \?\?/);
});

console.log(`${passed} sketch tests passed`);
