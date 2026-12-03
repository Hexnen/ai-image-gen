// ai-gen's node test run: first the copy checks of the vendored dev-shared libraries (scripts/shared/sync/, assets/, color/ must equal
// their MANIFEST.json: Data/dev-shared/<lib>/sync.mjs --check; stage 5, sync-primitives.md §14), then every dev/test-*.mjs, one node process each, from the module folder.
// No network, no Foundry, no paid calls (the tests use mocks).
//   node dev/run-tests.mjs [filter]      (filter = part of a test file name, e.g. "depth" or "test-plan-")
// Prints ok/FAIL per file with its time and last output line, the tail of a failing file's output, and a summary.
// Exit code 1 when any file fails (or the filter matches nothing).
import { spawnSync } from "node:child_process";
import { readdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const filter = process.argv[2] ?? "";
const files = readdirSync(path.join(mod, "dev")).filter((f) => /^test-.*\.mjs$/.test(f) && f.includes(filter)).sort();
if (!files.length) {
  console.log(`no dev/test-*.mjs matches "${filter}"`);
  process.exit(1);
}

const failed = [];
const t00 = Date.now();
const syncTool = path.resolve(mod, "../../dev-shared/moinen-sync/sync.mjs");
if (!filter) {
  if (!existsSync(syncTool)) { console.log(`FAIL moinen-sync copy check: ${syncTool} not found`); failed.push("moinen-sync copy check"); }
  else {
    const r = spawnSync(process.execPath, [syncTool, "--check", "."], { cwd: mod, encoding: "utf8", timeout: 120000 });
    const out = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim();
    const ok = r.status === 0;
    if (!ok) failed.push("moinen-sync copy check");
    const lines = out.split(/\r?\n/);
    console.log(`${ok ? "ok  " : "FAIL"} moinen-sync copy check ${lines.at(-1) ?? ""}`);
    if (!ok) console.log(lines.slice(-30).map((l) => `     ${l}`).join("\n"));
  }
  // moinen-assets (downloads audit step 2), moinen-color (the colour sampler, map-edge-glow plan phase 0) and moinen-glwarm (the
  // shader warm-up, 2026-12-03): scripts/shared/assets/, color/ and glwarm/ must equal their MANIFEST.json (dev-shared/<lib>/sync.mjs)
  for (const lib of ["moinen-assets", "moinen-color", "moinen-glwarm"]) {
    const tool = path.resolve(mod, `../../dev-shared/${lib}/sync.mjs`);
    if (!existsSync(tool)) { console.log(`FAIL ${lib} copy check: ${tool} not found`); failed.push(`${lib} copy check`); continue; }
    const r = spawnSync(process.execPath, [tool, "--check", "."], { cwd: mod, encoding: "utf8", timeout: 120000 });
    const lines = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim().split(/\r?\n/);
    if (r.status !== 0) failed.push(`${lib} copy check`);
    console.log(`${r.status === 0 ? "ok  " : "FAIL"} ${lib} copy check ${lines.at(-1) ?? ""}`);
  }
}
for (const f of files) {
  const t0 = Date.now();
  const r = spawnSync(process.execPath, [path.join("dev", f)], { cwd: mod, encoding: "utf8", timeout: 300000, maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim();
  const last = ((r.stdout ?? "").trim() || out).split(/\r?\n/).at(-1) ?? "";
  const ok = r.status === 0;
  if (!ok) failed.push(f);
  const why = r.error ? ` [${r.error.code ?? r.error.message}]` : r.signal ? ` [${r.signal}]` : "";
  console.log(`${ok ? "ok  " : "FAIL"} ${f} (${((Date.now() - t0) / 1000).toFixed(1)} s)${why} ${last.slice(0, 160)}`);
  if (!ok) console.log(out.split(/\r?\n/).slice(-30).map((l) => `     ${l}`).join("\n"));
}
const secs = ((Date.now() - t00) / 1000).toFixed(1);
console.log(failed.length
  ? `\n${files.length - failed.length}/${files.length} files passed in ${secs} s; FAILED: ${failed.join(", ")}`
  : `\nall ${files.length} files passed in ${secs} s`);
process.exitCode = failed.length ? 1 : 0;
