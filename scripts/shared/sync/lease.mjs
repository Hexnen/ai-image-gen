// S7 `lease`: exclusivity for a long task that any client may run (sync-primitives.md §4 S7; pattern P3). Generalises IPU
// tactics/store.mjs claim, session/store commit, chargen/apply lock and ai-gen batch/record.mjs claimLease. Use it only where
// the work cannot go to one writer (S2 + S3), e.g. a paid batch a GM runs with their own API key [D?, Dodatek B 5].
//
//   const l = S.lease(doc, path, {ttl = 60000, settleMs = 1000})
//   await l.claim()     -> true when this PAGE holds it: read; when free (or ours), write {page, user, until, gen}, wait
//                          settleMs, read back: ours only if the record is still exactly ours (two claims at once: the later
//                          write wins on the server, F4, and both claimers read the same winner back)
//   await l.renew()     -> false when it is no longer ours (somebody took it after it lapsed)
//   await l.release()   deletes the record when it is ours
//   l.held()            ours and not expired (local copy, no waiting)
//   l.fence()           our gen while held, else null: put it into the task's writes; readers call l.accepts(gen) and
//                       ignore state written under an older gen (advisory fencing: the server has no CAS, F4)
//   l.current()         {rec, live} as this client sees it
//
// A lease record is live only while ALL hold (else anybody may take it):
//   - until > server time (io.serverNow(): server EPOCH ms, D51; never Date.now() of this or another computer: bughunt R4-32),
//     and until is not further ahead than 2*ttl + FUTURE_SLACK_MS (else it was written under another clock, e.g. by a server
//     whose wall clock went back between boots: such a record could block for hours);
//   - its user is active (F12 [K]);
//   - when it is a page of THIS user: that page answers the S1 protocol (it is this page or a known sibling). A page of
//     another user cannot be pinged (S1 talks only to its own user): its lease lives until `until` or until its user leaves.
//     That is what R5-01/R5-04 (a dead lead kept the lease) needed for the common case: one GM, two tabs.
// In doubt a page does not take the lease: the task waits for ttl. Server time unknown (serverNow() NaN, e.g. before
// game.time synced, D51): claim() and renew() return false and write nothing, held() is false, current().live is true.

export const TTL_MS = 60000;
export const SETTLE_MS = 1000;
export const FUTURE_SLACK_MS = 5000;

export function createLeases({ io, page, docWrite }) {
  const log = (kind, extra) => io.trace?.push({ page: page.id, kind: `lease.${kind}`, ...extra });
  const serverNow = () => { const t = typeof io.serverNow === "function" ? io.serverNow() : io.now(); return typeof t === "number" ? t : NaN; };
  const known = (t) => Number.isFinite(t);
  const pause = (ms) => new Promise((r) => io.setTimer(r, ms));
  const getPath = (o, p) => String(p).split(".").reduce((x, k) => (x == null ? undefined : x[k]), o);

  function liveRec(rec, ttl, now = serverNow()) {
    if ( !rec || typeof rec !== "object" || typeof rec.page !== "string" ) return false;
    if ( known(now) ) {   // unknown time: in doubt the record is live (nobody takes it)
      const until = Number(rec.until);
      if ( !(until > now) ) return false;
      if ( until - now > 2 * ttl + FUTURE_SLACK_MS ) return false;
    }
    if ( rec.user !== io.userId && !io.user(rec.user)?.active ) return false;
    if ( rec.user === io.userId && rec.page !== page.id && !page.peers().some((p) => p.id === rec.page) ) return false;
    return true;
  }

  return function lease(doc, path, { ttl = TTL_MS, settleMs = SETTLE_MS } = {}) {
    const h = typeof doc?.read === "function" ? doc : io.doc(doc);
    if ( !h ) throw new Error("moinen-sync: lease needs a document");
    const read = () => getPath(h.read(), path) ?? null;
    let mine = null;      // the record this page wrote last
    let chain = Promise.resolve();
    const serial = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
    const ours = (rec) => !!rec && !!mine && rec.page === page.id && Number(rec.gen) === mine.gen;

    const l = {
      current: () => { const rec = read(); return { rec, live: liveRec(rec, ttl) }; },
      held: () => { const rec = read(); return ours(rec) && Number(rec.until) > serverNow(); },
      fence: () => (l.held() ? mine.gen : null),
      accepts: (gen) => { const rec = read(); return Number(gen) >= (Number(rec?.gen) || 0); },

      claim: () => serial(async () => {
        await page.acting();   // the settle window: this page knows its siblings before it judges a sibling's lease
        const now = serverNow();
        if ( !known(now) ) { log("noclock", { path }); return false; }
        const cur = read();
        if ( ours(cur) && liveRec(cur, ttl, now) ) return renewNow();
        if ( liveRec(cur, ttl, now) ) { log("busy", { path, holder: cur.page }); return false; }
        const next = { page: page.id, user: io.userId, until: now + ttl, gen: (Number(cur?.gen) || 0) + 1 };
        mine = next;
        try { await docWrite.patch(h, path, next); }
        catch ( e ) { log("fail", { path, error: String(e?.message ?? e) }); mine = null; return false; }
        await pause(settleMs);   // a parallel claim's write reaches every client within this (last write wins on the server)
        const won = ours(read());
        log(won ? "claim" : "lost", { path, gen: next.gen });
        if ( !won ) mine = null;
        return won;
      }),

      renew: () => serial(renewNow),

      release: () => serial(async () => {
        const cur = read();
        if ( !ours(cur) ) { mine = null; return false; }
        mine = null;
        await docWrite.patch(h, path, undefined, { stored: cur });
        log("release", { path });
        return true;
      })
    };

    async function renewNow() {
      const now = serverNow();
      if ( !known(now) ) { log("noclock", { path }); return false; }   // cannot extend; the record stays as it is
      const cur = read();
      if ( !ours(cur) || !liveRec(cur, ttl, now) ) { mine = null; return false; }
      const next = { ...cur, until: now + ttl };
      await docWrite.patch(h, path, next, { stored: cur });
      mine = { ...next, gen: Number(next.gen) };
      return true;
    }
    return l;
  };
}
