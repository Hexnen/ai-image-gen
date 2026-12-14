// UX phase 0 (N4, F8, F9, F11, F24): pure rules of the Generate dialog and the budget limits (scripts/gen-rules.mjs).
// Run from the module folder: node dev/test-gen-rules.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { evaluateLimits, capOf, fmtMoney, runBlockers, runOutcome, classifyError, statusOf } from "../scripts/gen-rules.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const limits = { daily: 5, monthly: 50, perRequest: 1, batchSize: 50 };

// ---------- limits ----------
test("0 / empty / invalid limit = no limit", () => {
  assert.equal(capOf(0), Infinity);
  assert.equal(capOf(""), Infinity);
  assert.equal(capOf(undefined), Infinity);
  assert.equal(capOf(-3), Infinity);
  assert.equal(capOf(2), 2);
  assert.equal(evaluateLimits({ est: 999, count: 1, usage: { day: 999, month: 999 }, limits: { daily: 0, monthly: 0, perRequest: 0 } }), null);
});

test("within all limits: null", () => {
  assert.equal(evaluateLimits({ est: 0.2, count: 1, usage: { day: 4, month: 10 }, limits }), null);
});

test("daily refusal carries spent, remaining, run estimate (the dialog's $0.48 vs $0.38 left)", () => {
  const r = evaluateLimits({ est: 0.48, count: 4, usage: { day: 4.62, month: 10 }, limits });
  assert.equal(r.which, "daily");
  assert.equal(r.cap, 5);
  assert.equal(r.spent, 4.62);
  assert.ok(Math.abs(r.remaining - 0.38) < 1e-9);
  assert.equal(r.est, 0.48);
  assert.equal(r.count, 4);
});

test("committed (in flight + running batches) counts against the budget and lowers what is left", () => {
  const r = evaluateLimits({ est: 0.2, usage: { day: 4.5, month: 0 }, committed: 0.4, limits });
  assert.equal(r.which, "daily");
  assert.ok(Math.abs(r.remaining - 0.1) < 1e-9);
  assert.equal(r.committed, 0.4);
  assert.equal(evaluateLimits({ est: 0.2, usage: { day: 4.5, month: 0 }, committed: 0.2, limits }), null, "4.5+0.2+0.2 = 4.9 fits");
});

test("remaining never goes negative", () => {
  const r = evaluateLimits({ est: 0.1, usage: { day: 7, month: 0 }, limits });
  assert.equal(r.remaining, 0);
});

test("monthly checked after daily", () => {
  const r = evaluateLimits({ est: 1, usage: { day: 0, month: 49.5 }, limits });
  assert.equal(r.which, "monthly");
  assert.ok(Math.abs(r.remaining - 0.5) < 1e-9);
});

test("per-request limit = per IMAGE on every provider: 8 versions at $0.2 pass a $1 cap", () => {
  // before: OpenAI checked the whole n-image request ($1.60 > $1, blocked) while Gemini passed
  assert.equal(evaluateLimits({ est: 1.6, count: 8, usage: { day: 0, month: 0 }, limits: { ...limits, daily: 0 } }), null);
  const r = evaluateLimits({ est: 2.4, count: 2, usage: { day: 0, month: 0 }, limits: { ...limits, daily: 0, monthly: 0 } });
  assert.equal(r.which, "perRequest");
  assert.equal(r.perImage, 1.2);
});

test("explicit perImage wins over est / count", () => {
  const r = evaluateLimits({ est: 1, count: 2, perImage: 1.5, usage: {}, limits: { perRequest: 1 } });
  assert.equal(r.which, "perRequest");
  assert.equal(r.perImage, 1.5);
});

test("batch size only for Batch", () => {
  assert.equal(evaluateLimits({ est: 0.1, count: 8, batch: false, usage: {}, limits: { batchSize: 4 } }), null);
  const r = evaluateLimits({ est: 0.1, count: 8, batch: true, usage: {}, limits: { batchSize: 4 } });
  assert.equal(r.which, "batchSize");
  assert.equal(r.cap, 4);
});

test("fmtMoney: 3 decimals below 10 cents", () => {
  assert.equal(fmtMoney(0.0397), "$0.040");
  assert.equal(fmtMoney(0.032), "$0.032");
  assert.equal(fmtMoney(4.62), "$4.62");
  assert.equal(fmtMoney(0), "$0.00");
  assert.equal(fmtMoney(0.0006), "$0.0006", "under a cent: four decimals (Runware)");
});

// ---------- blockers (F24) ----------
test("blockers: none when everything is ready", () => {
  assert.deepEqual(runBlockers({ hasKey: true, description: "goblin", prompt: "goblin", refsTotal: 1, maxRefs: 16 }), []);
});
test("blockers: no key (with an action), no description, too many refs, limit", () => {
  const b = runBlockers({ hasKey: false, description: "  ", prompt: "", refsTotal: 17, maxRefs: 16, limit: { which: "daily" } });
  assert.deepEqual(b.map((x) => x.id), ["noKey", "noDescription", "tooManyRefs", "limit"]);
  assert.equal(b[0].action, "openKeys");
  assert.equal(b[3].action, "openLimits");
});
test("blockers: description present but the template renders empty", () => {
  assert.deepEqual(runBlockers({ description: "x", prompt: "   " }).map((x) => x.id), ["emptyPrompt"]);
});

// ---------- what the button will do (today's behaviour) ----------
test("run outcome", () => {
  // UX phase 1 (owner decision B): Teraz with one version always previews; nothing is applied unseen
  assert.equal(runOutcome("fast", 1, false), "previewNow");
  assert.equal(runOutcome("fast", 1, true), "previewNow");
  assert.equal(runOutcome("fast", 3, false), "pickNow");
  assert.equal(runOutcome("batch", 1), "applyLater");
  assert.equal(runOutcome("batch", 4), "pickLater");
});

// ---------- error kinds (F11/I-12) ----------
const k = (e) => classifyError(e);
test("moderation (OpenAI, Gemini batch) -> edit description", () => {
  assert.deepEqual(k({ message: "OpenAI gpt-image-2.6 HTTP 400: Your request was rejected as a result of our safety system. [moderation_blocked]", status: 400 }), { kind: "moderation", action: "editDescription" });
  assert.equal(k({ message: "blocked (SAFETY)" }).kind, "moderation");
  assert.equal(k({ message: "Gemini: finishReason IMAGE_SAFETY" }).kind, "moderation");
});
test("Gemini text-only answer -> noImage, edit description", () => {
  assert.deepEqual(k({ message: "Gemini: brak obrazu w odpowiedzi — I can't create that." }), { kind: "noImage", action: "editDescription" });
});
test("missing / invalid key -> open keys", () => {
  assert.equal(k({ message: "OpenAI x HTTP 401: Incorrect API key provided [invalid_api_key]" }).action, "openKeys");
  assert.equal(k({ message: "Gemini x HTTP 400: API key not valid. [INVALID_ARGUMENT]" }).kind, "key");
  assert.equal(k(Object.assign(new Error("No API key for OpenAI."), { code: "no-key" })).kind, "key");
  assert.equal(k({ name: "ApiKeyError", message: "the key has a non-ASCII character" }).kind, "key");
  assert.equal(k({ message: "Gemini x HTTP 403: denied", status: 403 }).kind, "key");
});
test("budget limit -> open limits", () => {
  assert.deepEqual(k({ name: "LimitError", message: "Limit dzienny" }), { kind: "limit", action: "openLimits" });
  assert.equal(k({ aiimgLimit: true, message: "x" }).kind, "limit");
});
test("network / timeout / rate / server -> retry", () => {
  assert.deepEqual(k({ name: "NetworkError", message: "No network connection." }), { kind: "network", action: "retry" });
  assert.equal(k({ name: "TimeoutError", message: "Request timed out" }).kind, "timeout");
  assert.equal(k({ message: "x HTTP 429: Rate limit reached" }).kind, "rate");
  assert.equal(k({ message: "x HTTP 503: The model is overloaded" }).kind, "server");
});
test("network / timeout recognised by the provider layer's text when the name was lost", () => {
  assert.equal(k({ message: "Could not read the provider's response (network error, or the provider rejected the request without CORS headers). Check the API key and your connection." }).kind, "network");
  assert.equal(k({ message: "No network connection." }).kind, "network");
  assert.equal(k({ message: "Request timed out (the provider may still have processed and billed it)." }).kind, "timeout");
  assert.equal(k({ message: "x HTTP 504: Gateway timeout" }).kind, "server", "an HTTP status wins over the word");
});
test("flow keeps name/status of the failure on the thrown error (source contract)", () => {
  const flow = fs.readFileSync(new URL("../scripts/generate-flow.mjs", import.meta.url), "utf8");
  assert.match(flow, /errName: e\?\.name, status: e\?\.status/);
  assert.match(flow, /if \(f0\?\.errName && f0\.errName !== "Error"\) e\.name = f0\.errName;/);
});
test("provider quota is not our limit: no button", () => {
  assert.deepEqual(k({ message: "x HTTP 429: You exceeded your current quota [insufficient_quota]" }), { kind: "quota", action: "" });
});
test("cancelled, other", () => {
  assert.equal(k({ name: "AbortError", message: "Cancelled." }).kind, "cancelled");
  assert.deepEqual(k({ message: "x HTTP 400: Invalid size" }), { kind: "other", action: "" });
});
test("statusOf reads e.status or the message", () => {
  assert.equal(statusOf({ status: 502 }), 502);
  assert.equal(statusOf({ message: "OpenAI m HTTP 401: x" }), 401);
  assert.equal(statusOf({ message: "nothing" }), 0);
});

// ---------- source contracts ----------
const src = (p) => fs.readFileSync(new URL(`../scripts/${p}`, import.meta.url), "utf8");
test("one price: the dialog estimate and the test estimate use estimateInfo().limit, the same as the check", () => {
  const flow = src("generate-flow.mjs");
  assert.match(flow, /return \{ cost: i\.limit \* count, perImage: i\.limit, source: i\.source, n: i\.n \};/);
  assert.match(flow, /return \{ cost: i\.limit \* count, source: i\.source, n: i\.n \};/);
  // (the prompt's length prices its text input: fix 2026-12-09, the long sketch prompt)
  assert.match(flow, /const one = estimateFast\(cfg, refsTotal, \{ promptChars: String\(prompt \?\? ""\)\.length \}\);/);
  assert.match(flow, /reserveBudget\(est, \{ count, perRequest: one \}\)/, "per image on every provider");
});
test("pre-flight refusals are not logged (no preFail for empty prompt / no key / validation)", () => {
  const flow = src("generate-flow.mjs");
  assert.ok(!/preFail\(new Error\("Empty prompt/.test(flow));
  assert.ok(!/preFail\(new Error\(`No API key/.test(flow));
  assert.match(flow, /preFail\(e, "limit-blocked", "blocked", est, "estimated"\)/, "limit blocks are still logged");
});
test("dialog: buttons are gated and the run gets the abort signal", () => {
  const d = src("generate-dialog.mjs");
  // UX phase 1 (owner decision B): Teraz never applies directly; every run goes through the preview / picker
  assert.doesNotMatch(d, /runFast\(/);
  assert.doesNotMatch(d, /name=preview|this\.preview/);
  assert.match(d, /generateCandidates\(this.doc, description, \{ count, extraRefs: refs, extraRefPurposes, subjectRef, sheetRef, overrides, signal, typeKey, targets, pipeline \}\)/);
  // F13 + F3: the settings open on the type this run uses (the token sub-type for a token run)
  assert.match(d, /ImageConfigApp\.open\(\{ typeKey: this\.#typeKey\(\) \}\)/);
});

console.log(`\n${passed} passed`);
