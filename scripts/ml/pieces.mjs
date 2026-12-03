// The model worker's side of model-host run `pieces` (2026-12-03): big arrays the page sends in moved slices ("put"), given to
// the next run as args[name]. A run may KEEP some of them (`keep` {name: tag}) for a later run that names the same tag in
// `reuse` instead of sending the array again: one portrait's pixels go to the depth worker once for the depth step, the
// figure mask and the post's guide (each was a 25 MB clone at 1882x3344, one ~10-40 ms page task). What a run keeps lives
// until the next run: a run that does not keep a piece frees it. No Foundry, no DOM; the tests' fake worker uses it too.

/** -> {put(msg), drop(), args(runMsg) -> the run's args, kept() -> names kept now}. */
export function pieceStore() {
  let put = new Map(), kept = new Map();   // name -> array being filled; name -> {tag, a}
  return {
    /** {name, length, at, part}: a slice set at `at` (a new array when `at` is 0). */
    put({ name, length, at, part }) {
      let a = put.get(name);
      if (!a || at === 0) put.set(name, (a = new part.constructor(length)));
      a.set(part, at);
    },
    /** An abort: half-sent slices go (kept pieces stay: they are whole). */
    drop() { put = new Map(); },
    /**
     * {args, reuse, keep} -> args with the sent pieces and the reused ones. Throws code "pieceGone" when a reused piece is not
     * here (another run came between, or a new worker): the page sends it again. Only `keep`'s pieces stay after this.
     */
    args({ args = {}, reuse = {}, keep = {} }) {
      const fresh = Object.fromEntries(put), had = kept;
      put = new Map(); kept = new Map();
      const old = {};
      for (const [name, tag] of Object.entries(reuse ?? {})) {
        if (had.get(name)?.tag !== tag) throw Object.assign(new Error(`model worker: piece ${name} is not here`), { code: "pieceGone" });
        old[name] = had.get(name).a;
      }
      const all = { ...(args ?? {}), ...old, ...fresh };
      for (const [name, tag] of Object.entries(keep ?? {})) if (all[name]) kept.set(name, { tag, a: all[name] });
      return all;
    },
    kept: () => [...kept.keys()]
  };
}
