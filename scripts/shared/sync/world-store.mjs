// S6 `worldStore`: a world setting written by operations, never by whole values from many clients (sync-primitives.md §4 S6;
// patterns P2, P5). One writer (an S2 role) applies every operation in one queue: fresh read -> op -> set. Everybody else
// asks the writer through S3 (rpc). Patterns it generalises: TH writer.mjs (stageOp/applyHere), LETR styleOp.
//
//   const store = S.worldStore(key, {role = "activeGM", ops: {name(value, args, ctx) => next}, auth, idempotent, settleMs})
//        key "namespace.name" of a setting the module registered (scope "world"). Call in init on EVERY client.
//        ops: pure, synchronous functions of (current value, args, ctx {sender, requestId, local}) (an op that awaits a timer
//        between the read and the write may run on a page that a sibling replaced meanwhile, D20); return the new value; returning the
//        same object (===) or undefined writes nothing. ctx.reply = x sets what op() resolves with (default: the stored value).
//        A throw rejects op() with the error's message (only the message crosses the wire).
//        auth(sender: User, {op, args}) => boolean on the writer; default: GMs only ("a player never writes world settings";
//        a module may let players ask for a checked op, as TH does for expressions).
//        idempotent: every op of this store may run twice without harm (then a timed-out op is retried at a new writer).
//   await store.op(name, args)      on the writer's acting page: locally, through the same queue; elsewhere rpc.ask
//   store.get()                     the current value (this client's copy)
//   store.onChange(fn)              fn(value, {userId, options, own}) on every client (F9: create/update hooks everywhere)
//   await store.seed(value)         first creation of the setting, by the writer only, and only when no Setting document exists
//                                   yet (F9: two first writes at once make two documents; R3-15/R5-07: a browser-side value
//                                   never overwrites a world value somebody already saved). Resolves true when it wrote.
//
// Failure: no writer online -> op() rejects "noWriter" (a player does not write instead). The writer's page refuses to write
// before Foundry is ready (Foundry would throw) by waiting for it. Right after the role becomes this page's, the first write
// waits settleMs (default 1000): the old writer's last write may still be on its way, and reading before it lands would drop
// it (F4: no CAS). Delivery: rpc's (once per request; a request in flight at a dying writer page is taken over, D17).
// A stale writer page (reconnected since load, D19: it may have missed broadcasts, even the echo of its own last write)
// refuses with "stale" instead of writing from an old copy; it acts only when its user has no fresh page, and a reload
// cures it. A write whose answer never comes (F18 [K]: Foundry's SocketInterface.dispatch has no timeout; the ack dies with
// the connection) fails the op with "writeTimeout" after WRITE_MS, so the queue moves on instead of hanging for good.
// Foundry facts: F9 [K] client-settings.mjs:291-300 (set replaces the whole value), setting.mjs:41-51, world-settings.mjs:35.

export const SETTLE_MS = 1000;
export const WRITE_MS = 15000;
const SEED = "__seed";

export function createWorldStores({ io, page, roles, rpc }) {
  const stores = new Map();
  const log = (kind, extra) => io.trace?.push({ page: page.id, kind: `store.${kind}`, ...extra });
  let readyP = null;
  const ready = () => (readyP ??= new Promise((r) => { if ( io.ready ) io.ready(r); else r(); }));
  const pause = (ms) => new Promise((r) => io.setTimer(r, ms));
  const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const timed = (p) => {
    let t;
    const guard = new Promise((_, reject) => { t = io.setTimer(() => reject(new Error("writeTimeout")), WRITE_MS); });
    return Promise.race([Promise.resolve(p), guard]).finally(() => io.clearTimer(t));
  };

  return function worldStore(key, { role = "activeGM", ops = {}, auth = (u) => !!u?.isGM, idempotent = false, settleMs = SETTLE_MS } = {}) {
    if ( stores.has(key) ) return stores.get(key);
    if ( !io.settings ) throw new Error("moinen-sync: worldStore needs io.settings");
    if ( !roles.has(role) ) {
      if ( role === "activeGM" ) roles.define(role, "activeGM");
      else throw new Error(`moinen-sync: worldStore "${key}": role "${role}" is not defined`);
    }
    const rpcName = `ws:${key}`;
    let gainedAt = roles.isMineNow(role) ? -Infinity : null;   // mine from the start: nobody wrote before this page
    roles.onChange(role, ({ mine }) => { gainedAt = mine ? io.now() : null; });

    // waits come before rpc's acting check (prepare); from that check to the write nothing waits on a timer (D20)
    async function prepare() {
      await ready();
      if ( gainedAt !== null && gainedAt !== -Infinity ) {
        const wait = gainedAt + settleMs - io.now();
        if ( wait > 0 ) { log("settle", { key, wait }); await pause(wait); }
      }
    }
    async function apply({ op, args }, ctx) {
      if ( roles.holderId(role) !== io.userId ) throw new Error("notWriter");
      if ( page.stale?.() ) { log("stale", { key, op }); throw new Error("stale"); }
      if ( op === SEED ) {
        if ( io.settings.exists(key) ) return false;
        await timed(io.settings.set(key, args, page.mark({})));
        log("seed", { key });
        return true;
      }
      const fn = ops[op];
      if ( typeof fn !== "function" ) throw new Error("badRequest");
      const cur = io.settings.get(key);
      const c = { ...ctx, reply: undefined };
      const next = await fn(copy(cur), args, c);
      const changed = next !== undefined && JSON.stringify(next) !== JSON.stringify(cur);
      if ( changed ) await timed(io.settings.set(key, next, page.mark({})));
      log("op", { key, op, changed });
      return c.reply !== undefined ? c.reply : (changed ? next : cur);
    }

    rpc.handle(rpcName, apply, {
      role, idempotent, prepare,
      auth: (user, data) => !!data && typeof data.op === "string" && (data.op === SEED ? !!user?.isGM : !!auth(user, data))
    });

    const store = {
      key, role,
      get: () => io.settings.get(key),
      op: (name, args) => rpc.ask(rpcName, { op: name, args }, { role }),
      seed: (value) => rpc.ask(rpcName, { op: SEED, args: value }, { role }),
      onChange(fn) {
        return io.settings.onChange((k, info) => {
          if ( k !== key || info?.source !== "world" ) return;
          try { fn(io.settings.get(key), { userId: info.userId ?? null, options: info.options ?? {}, own: page.isOwn(info.options) }); }
          catch ( e ) { console.warn(`moinen-sync | worldStore ${key} onChange`, e); }
        });
      }
    };
    stores.set(key, store);
    return store;
  };
}
