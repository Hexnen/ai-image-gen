// UX phase 0 (F5): free "Sprawdź" key check (scripts/key-probe.mjs). Fake fetch only, fake keys, no network.
// Run from the module folder: node dev/test-key-probe.mjs
import assert from "node:assert/strict";
import { probeKey, probeState, PROBES, canProbe } from "../scripts/key-probe.mjs";

const KEY = "sk-TEST-0000";
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
/** fake fetch: records every call, answers with the given status/body or throws */
const fake = (status, body = "", { throwErr } = {}) => {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init });
    if (throwErr) throw throwErr;
    return { ok: status >= 200 && status < 300, status, text: async () => body };
  };
  fn.calls = calls;
  return fn;
};

await test("every probe is a free read-only listing GET (never a generation endpoint)", async () => {
  for (const p of ["openai", "gemini", "openrouter", "anthropic"]) {
    assert.ok(canProbe(p));
    const f = fake(200);
    const r = await probeKey(p, KEY, { fetchImpl: f });
    assert.equal(r.state, "ok");
    assert.equal(f.calls.length, 1);
    const { url, init } = f.calls[0];
    assert.equal(init.method, "GET");
    assert.equal(init.body, undefined, "no body");
    assert.ok(/\/models\b|\/api\/v1\/key$/.test(new URL(url).pathname), `${p}: listing path (${url})`);
    assert.ok(!/images|generate|messages|chat|completions|batch|interactions/i.test(url), `${p}: not a paid endpoint`);
    assert.equal(init.credentials, "omit");
  }
  assert.equal(canProbe("nope"), false);
  assert.deepEqual(await probeKey("nope", KEY, { fetchImpl: fake(200) }), { state: "unsupported" });
});

await test("the key goes only into the auth header and never into the result", async () => {
  const f = fake(401, '{"error":{"message":"Incorrect API key provided: sk-TEST-0000"}}');
  const r = await probeKey("openai", ` ${KEY}\n`, { fetchImpl: f });
  assert.deepEqual(r, { state: "auth", status: 401 });
  assert.equal(f.calls[0].init.headers.Authorization, `Bearer ${KEY}`, "normalised key");
  assert.ok(!JSON.stringify(r).includes(KEY));
  assert.ok(!f.calls[0].url.includes(KEY), "never in the URL");
  const g = fake(200);
  await probeKey("gemini", KEY, { fetchImpl: g });
  assert.equal(g.calls[0].init.headers["x-goog-api-key"], KEY);
  assert.ok(!g.calls[0].url.includes(KEY));
  const a = fake(200);
  await probeKey("anthropic", KEY, { fetchImpl: a });
  assert.equal(a.calls[0].init.headers["x-api-key"], KEY);
  assert.equal(a.calls[0].init.headers["anthropic-dangerous-direct-browser-access"], "true");
});

await test("empty and non-ASCII keys send nothing", async () => {
  const f = fake(200);
  assert.deepEqual(await probeKey("openai", "", { fetchImpl: f }), { state: "empty" });
  assert.deepEqual(await probeKey("openai", " ​ ", { fetchImpl: f }), { state: "empty" });
  assert.deepEqual(await probeKey("openai", "sk-TEST…0000", { fetchImpl: f }), { state: "bad-format" });
  assert.equal(f.calls.length, 0);
});

await test("status mapping: Gemini 400 API_KEY_INVALID is a bad key; 429 means the key works", async () => {
  assert.equal(probeState(200), "ok");
  assert.equal(probeState(401), "auth");
  assert.equal(probeState(400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'), "auth");
  assert.equal(probeState(400, "bad request"), "unknown");
  assert.equal(probeState(403), "forbidden");
  assert.equal(probeState(429), "rate");
  assert.equal(probeState(503), "server");
  assert.equal((await probeKey("gemini", KEY, { fetchImpl: fake(400, "API key not valid. Please pass a valid API key.") })).state, "auth");
});

await test("network error (no CORS on a wrong OpenAI key) and timeout", async () => {
  assert.equal((await probeKey("openai", KEY, { fetchImpl: fake(0, "", { throwErr: new TypeError("Failed to fetch") }) })).state, "network");
  const slow = (url, init) => new Promise((_, rej) => init.signal.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  assert.equal((await probeKey("openrouter", KEY, { fetchImpl: slow, timeoutMs: 20 })).state, "timeout");
});

await test("PROBES cover the three image providers, Anthropic and Runware", () => {
  assert.deepEqual(Object.keys(PROBES).sort(), ["anthropic", "gemini", "openai", "openrouter", "runware"]);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
