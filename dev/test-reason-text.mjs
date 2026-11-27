// error-text 2026-11-27: how a failure reason sits inside another message (scripts/reason-text.mjs), checked with the
// real en/pl strings. No Foundry, no network. Run: node dev/test-reason-text.mjs (from the module folder)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tidyReason, reasonSentence, joinReason, saysState, statusWithReason, reasonWithNote } from "../scripts/reason-text.mjs";
import { clipText } from "../scripts/batch/toast-text.mjs";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const LANG = Object.fromEntries(["en", "pl"].map((l) => [l, JSON.parse(readFileSync(new URL(`../lang/${l}.json`, import.meta.url), "utf8"))]));
const fmt = (l, k, d = {}) => {
  const s = LANG[l][k];
  assert.equal(typeof s, "string", `${l}: ${k} exists`);
  return s.replace(/\{(\w+)\}/g, (_, x) => (x in d ? String(d[x]) : `{${x}}`));
};

/** The defects this pass removes, in any composed text. */
function clean(s, label = s) {
  assert.ok(!/\([^()]*\(/u.test(s), `nested brackets: ${label}`);
  assert.ok(!/[.!?…][.,;:)]/u.test(s.replace(/\.\.\./g, "")), `doubled punctuation: ${label}`);
  assert.ok(!/:\s*[^:.]{0,6}:\s/u.test(s), `two colons in a row: ${label}`);
  assert.ok(!/\{\w+\}/u.test(s), `unfilled placeholder: ${label}`);
  assert.ok((s.match(/\bbłąd\b/giu) ?? []).length <= 1, `"błąd" twice: ${label}`);
  assert.ok(!/\s{2,}|\s$/u.test(s), `stray spaces: ${label}`);
}

test("tidyReason: trims, drops trailing punctuation and one pair of outer brackets", () => {
  assert.equal(tidyReason("  Dostawca odrzucił klucz API.  "), "Dostawca odrzucił klucz API");
  assert.equal(tidyReason("(Nieudane: 2)"), "Nieudane: 2");
  assert.equal(tidyReason("Upload failed: "), "Upload failed");
  assert.equal(tidyReason("Coś (ważne)"), "Coś (ważne)", "inner brackets stay");
  assert.equal(tidyReason(null), "");
});

test("reasonSentence: capital letter, exactly one closing mark", () => {
  assert.equal(reasonSentence("dostawca odrzucił klucz API"), "Dostawca odrzucił klucz API.");
  assert.equal(reasonSentence("Dostawca odrzucił klucz API.."), "Dostawca odrzucił klucz API.");
  assert.equal(reasonSentence("Naprawdę?"), "Naprawdę?");
  assert.equal(reasonSentence("Bardzo długi tekst…"), "Bardzo długi tekst…");
  assert.equal(reasonSentence(""), "");
  assert.equal(reasonSentence("messages.0.content: field required"), "messages.0.content: field required.", "code keeps its case");
});

test("joinReason: next sentence, head's own ':' or '.' dropped, no reason = head unchanged", () => {
  assert.equal(joinReason("Nie udało się: Portret.", "Brak klucza API dla OpenAI."), "Nie udało się: Portret. Brak klucza API dla OpenAI.");
  assert.equal(joinReason("Anthropic odrzucił zapytanie.", "prompt is too long"), "Anthropic odrzucił zapytanie. Prompt is too long.");
  assert.equal(joinReason("Nie udało się: Portret.", ""), "Nie udało się: Portret.");
  assert.equal(joinReason("Nadal niezapisane:", "x"), "Nadal niezapisane. X.");
  assert.equal(joinReason("", "x"), "X.");
});

test("saysState: the state word already in the reason (pl and en)", () => {
  assert.ok(saysState("błąd", "Dostawca zwrócił błąd (zobacz Szczegóły)."));
  assert.ok(saysState("anulowany", "Anulowano u dostawcy."));
  assert.ok(saysState("cancelled", "Cancelled at the provider."));
  assert.ok(saysState("failed", "Upload failed for x."));
  assert.ok(!saysState("błąd", "Dostawca odrzucił klucz API."));
  assert.ok(!saysState("failed", "The provider rejected the API key."));
});

test("toast line: the bug report text reads naturally now (pl + en, every batch reason)", () => {
  const reasons = Object.keys(LANG.pl).filter((k) => k.startsWith("AIIMG.Batches.Reason.") && k !== "AIIMG.Batches.Reason.Other");
  assert.ok(reasons.includes("AIIMG.Batches.Reason.OtherToast"));
  for (const l of ["pl", "en"]) {
    for (const state of ["error", "cancelled", "partial"]) {
      const st = fmt(l, `AIIMG.Notify.One.${state}`);
      for (const k of reasons) {
        const line = `Szara Wampirzyca · Mina: ${statusWithReason(st, fmt(l, k), { dedupe: state !== "partial", max: 90, clip: clipText })}`;
        clean(line, `${l} ${state} ${k}: ${line}`);
      }
    }
  }
  // the exact case from dev/notify-fix.md
  const pl = statusWithReason(fmt("pl", "AIIMG.Notify.One.error"), fmt("pl", "AIIMG.Batches.Reason.OtherToast"), { dedupe: true, max: 90, clip: clipText });
  assert.equal(pl, "błąd. Dostawca nie wykonał zlecenia; jego komunikat jest w Pracowni.");
  const en = statusWithReason(fmt("en", "AIIMG.Notify.One.error"), fmt("en", "AIIMG.Batches.Reason.OtherToast"), { dedupe: true, max: 90, clip: clipText });
  assert.equal(en, "failed. The provider did not complete it; its message is in the Studio.");
  // a reason that says the state itself stands alone (no "anulowany. Anulowano …", no "błąd. … błąd")
  assert.equal(statusWithReason("anulowany", fmt("pl", "AIIMG.Batches.Reason.Cancelled"), { dedupe: true }), "Anulowano u dostawcy.");
  assert.equal(statusWithReason("błąd", "Dostawca zwrócił błąd (zobacz Szczegóły).", { dedupe: true }), "Dostawca zwrócił błąd (zobacz Szczegóły).");
  // partial keeps its state (it says what came), even when the reason repeats a word
  assert.equal(statusWithReason("gotowy, część nieudana", "Dostawca nie zwrócił dla niego obrazu."), "gotowy, część nieudana. Dostawca nie zwrócił dla niego obrazu.");
  // long reasons are clipped before the sentence mark: "…" and no extra "."
  const long = statusWithReason("błąd", "a".repeat(10) + " " + "b".repeat(200), { max: 90, clip: clipText });
  assert.ok(long.endsWith("…") && !long.endsWith("….") && long.length <= 96, long);
  assert.equal(statusWithReason("gotowy i zapisany", ""), "gotowy i zapisany");
});

test("plan failure, retry, versions, enhance and Batches-window lines (pl + en)", () => {
  for (const l of ["pl", "en"]) {
    const didNot = joinReason(fmt(l, "AIIMG.Plan.Err.didNotArrive"), fmt(l, "AIIMG.Batches.Reason.Other"));
    clean(didNot, `${l} didNotArrive+detail: ${didNot}`);
    const fail = joinReason(fmt(l, "AIIMG.Plan.Fail.failed", { what: "Portret", error: "" }), didNot);
    clean(fail, `${l} Plan.Fail.failed: ${fail}`);
    assert.ok(!fail.includes("()"), fail);
    clean(fmt(l, "AIIMG.Plan.Fail.failed", { what: "Portret", error: "" }));
    const retry = fmt(l, "AIIMG.Batches.RetryFailed", { n: 2, error: reasonSentence("Upload failed for x: server said \"no\"") });
    clean(retry, `${l} RetryFailed: ${retry}`);
    const some = fmt(l, "AIIMG.Gen.SomeFailed", { failed: 1, total: 3, error: reasonSentence(fmt(l, "AIIMG.Err.moderation.Title")) });
    clean(some, `${l} Gen.SomeFailed: ${some}`);
    const tile = fmt(l, "AIIMG.Tile.SomeFailed", { n: 2, error: reasonSentence("No image in the batch response") });
    clean(tile, `${l} Tile.SomeFailed: ${tile}`);
    for (const k of ["request", "server"]) {
      const t = joinReason(fmt(l, `AIIMG.Enhance.Err.${k}`), "messages.0.content: field required");
      clean(t, `${l} Enhance.${k}: ${t}`);
    }
    const line = reasonWithNote(fmt(l, "AIIMG.Batches.Reason.Auth"), fmt(l, "AIIMG.Batches.Failed", { n: 2 }));
    clean(line, `${l} batches window: ${line}`);
    assert.equal(reasonWithNote("", fmt(l, "AIIMG.Batches.Failed", { n: 2 })), reasonSentence(fmt(l, "AIIMG.Batches.Failed", { n: 2 })));
  }
  assert.equal(joinReason(fmt("pl", "AIIMG.Plan.Fail.failed", { what: "Portret" }), "Brak klucza API dla OpenAI."), "Nie udało się: Portret. Brak klucza API dla OpenAI.");
  assert.equal(fmt("pl", "AIIMG.Gen.SomeFailed", { failed: 1, total: 3, error: reasonSentence("Dostawca zablokował treść opisu") }),
    "Nieudane wersje: 1 z 3. Dostawca zablokował treść opisu.");
  assert.equal(reasonWithNote(fmt("pl", "AIIMG.Batches.Reason.Auth"), fmt("pl", "AIIMG.Batches.Failed", { n: 2 })),
    "Dostawca odrzucił klucz API. Nieudane: 2.");
});

test("no reason sentence nests brackets or names 'Szczegóły' where none exist", () => {
  for (const l of ["pl", "en"]) {
    for (const [k, v] of Object.entries(LANG[l])) {
      if (!k.startsWith("AIIMG.Batches.Reason.")) continue;
      assert.ok(!/\([^()]*\(/u.test(v), `${l} ${k}`);
      if (k.endsWith("OtherToast")) assert.ok(!/Szczeg|Details/u.test(v), `${l} ${k} has no Details to point at`);
    }
  }
});

console.log(`# ${n} tests passed`);
