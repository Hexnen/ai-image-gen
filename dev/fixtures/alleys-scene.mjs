// The alleys test scene in small (the real one: three art styles painted for real, 2026-12-09), for node tests: used by
// test-sketch-alleys.mjs and test-sketch-paint-run2.mjs (one copy: no duplicated helpers). No Foundry, no network.
import * as Ly from "../../scripts/sketch/sketch-layout.mjs";
import { fakeScene } from "./fake-scene.mjs";

/**
 * The alleys in small: two buildings with doors, an alley between them with a named chain-link fence across it, ground areas
 * that overlap with no one standing on another (the alley strip and the sidewalk: equal stacking depth, the tie the renderer
 * used to break by document order), an overhead fire escape, a lamp post, washing machines, a light.
 */
export function alleys() {
  const { scene, adapter } = fakeScene({ w: 24, h: 16 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let n = 0;
  const W = (a, b, kind = "wall", label) => ({ _id: `w${n++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind, label }) });
  const D = (o) => ({ _id: `d${n++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  const R = (o) => ({ _id: `r${n++}`, ...Ly.roomData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  scene.walls.push(
    W([1, 1], [9, 1]), W([9, 1], [9, 9]), W([9, 9], [5, 9]), W([5, 9], [4, 9], "door"), W([4, 9], [1, 9]), W([1, 9], [1, 1]),
    W([13, 1], [21, 1]), W([21, 1], [21, 9]), W([21, 9], [17, 9]), W([17, 9], [16, 9], "door"), W([16, 9], [13, 9]), W([13, 9], [13, 1]),
    W([9, 5], [13, 5], "low", "chain-link fence")
  );
  scene.drawings.push(
    D({ label: "Side alley", x: 9, y: 0, w: 4, h: 12, layer: "floor" }),
    D({ label: "Sidewalk", x: 0, y: 10, w: 24, h: 2, layer: "floor" }),
    D({ label: "fire escape", x: 9, y: 2, w: 2, h: 2, layer: "overhead" }),
    D({ label: "street lamp post", x: 11, y: 12, w: 1, h: 1 }),
    D({ label: "washing machines", x: 2, y: 2, w: 4, h: 1 }),
    D({ label: "dumpster", x: 14, y: 2, w: 2, h: 1 }),
    R({ label: "Laundromat", x: 1, y: 1, w: 8, h: 8 }),
    R({ label: "Apartment Block", x: 13, y: 1, w: 8, h: 8 })
  );
  scene.lights.push({ _id: "l1", x: P(11.5, 12.5)[0], y: P(11.5, 12.5)[1], config: { bright: 100, dim: 200 } });
  return { scene, adapter };
}
