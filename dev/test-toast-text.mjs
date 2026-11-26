// notify-fix 2026-11-26: size rules of the batch toasts (scripts/batch/toast-text.mjs). No Foundry, no network.
// Run: node dev/test-toast-text.mjs (from the module folder)
import assert from "node:assert/strict";
import { clipText, fitSubject, toastSlice, TOAST_MAX_LINES, TOAST_SUBJECT_CHARS } from "../scripts/batch/toast-text.mjs";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };

test("short text stays as it is (whitespace collapsed)", () => {
  assert.equal(clipText("Poza intro"), "Poza intro");
  assert.equal(clipText("  Mina:\n Uśmiech  "), "Mina: Uśmiech");
  assert.equal(clipText(""), "");
  assert.equal(clipText(null), "");
});

test("long subject is clipped on a word boundary with an ellipsis", () => {
  const s = "Mina: Uśmiech, Szara Wampirzyca · Mina: Śmiech, Mina: Złość, Mina: Smutek, +6";
  const c = clipText(s);
  assert.ok(c.length <= TOAST_SUBJECT_CHARS, c);
  assert.ok(c.endsWith("…"));
  assert.ok(s.startsWith(c.slice(0, -1)), "a prefix of the original");
  assert.ok(!/[\s,·:]…$/u.test(c), "no dangling separator before the ellipsis");
});

test("one unbroken word is cut hard", () => {
  const c = clipText("x".repeat(200), 40);
  assert.equal(c.length, 40);
  assert.ok(c.endsWith("…"));
});

test("fitSubject: two groups, then one with +N, then clipped keeping +N", () => {
  const groups = ["Szara Wampirzyca · Mina: Uśmiech", "Szara Wampirzyca · Mina: Śmiech", ...Array(6).fill("X")];
  const build = (gs) => (k) => { const p = gs.slice(0, k); const more = gs.length - k; return more > 0 ? `${p.join(", ")}, +${more}` : p.join(", "); };
  assert.equal(fitSubject(build(["Poza intro"])), "Poza intro");
  assert.equal(fitSubject(build(["A", "B", "C"])), "A, B, +1");
  assert.equal(fitSubject(build(groups)), "Szara Wampirzyca · Mina: Uśmiech, +7");
  const long = fitSubject(build(["Bardzo długa nazwa postaci z przydomkiem Niezwykle Rozgadanej Wampirzycy · Mina: Uśmiech", "B"]));
  assert.ok(long.length <= TOAST_SUBJECT_CHARS, long);
  assert.ok(long.endsWith("…, +1"), long);
  const single = fitSubject(build(["y".repeat(100)]));
  assert.ok(single.length <= TOAST_SUBJECT_CHARS && single.endsWith("…"));
});

test("slice: up to max+1 shown, never 'and 1 more'", () => {
  const L = (k) => Array.from({ length: k }, (_, i) => i);
  assert.deepEqual(toastSlice(L(0)), { shown: [], more: 0 });
  assert.deepEqual(toastSlice(L(3)), { shown: L(3), more: 0 });
  assert.deepEqual(toastSlice(L(TOAST_MAX_LINES + 1)), { shown: L(TOAST_MAX_LINES + 1), more: 0 });
  const big = toastSlice(L(12));
  assert.equal(big.shown.length, TOAST_MAX_LINES);
  assert.equal(big.more, 12 - TOAST_MAX_LINES);
  assert.deepEqual(toastSlice(undefined), { shown: [], more: 0 });
});

console.log(`# ${n} tests passed`);
