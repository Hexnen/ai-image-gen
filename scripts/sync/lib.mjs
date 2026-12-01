// Stage 5 of the sync migration (2026-12-01, Data/dev-shared/sync-primitives.md §14): the module's ONE place that builds the
// vendored moinen-sync library (scripts/shared/sync/, never edited here: it is written by Data/dev-shared/moinen-sync/sync.mjs).
// The C6 single points are thin adapters over it:
//   sync/lib.mjs        S1 + S2 + S7  this page (id, acting, confirm, live siblings), the job roles, batch leases' clock
//   sync/bus.mjs        S4            one bus on the module socket (envelope, own page dropped, replays dropped)
//   sync/settings.mjs   S9            watch also hears a client setting changed in another tab (storage event)
//   sync/scope.mjs      S10           scope (a disposed scope's late hook call is dropped)
//   sync/doc-write.mjs  S5            serial() + dropKey (local queues stay: they serialise world SETTINGS, not documents)
//
// Roles (S2):
//   "jobs"      this GM user's ACTING page (policy owner = me while I am a GM). The batch poller / ingest, the settler and the
//               record clean-up run there: one page per GM user (before stage 5 every tab of every GM polled). Two GM USERS
//               may still both poll: the batch record's lease (S7) keeps one ingest at a time between them.
//   "activeGM"  the active GM's acting page: one-time world migrations at ready (they read-modify-write world settings).
//
// ALL PAGES OF A TABLE MUST RUN THE SAME VERSION of this module: the socket message travels in the bus envelope now, the batch
// leases have the library's shape ({page, user, until, gen}; an old {owner, until} lease is not live for a new page), and the
// pages of one user talk the library's page protocol. Reload every client after an update.
//
// Foundry vs node: in Foundry (game is foundry.Game with a socket) the library is built at init (module.mjs calls syncLib()); the
// page election runs on the carrier module's socket (the lowest id among the active modules that carry a copy and "socket": true).
// In the node tests (a plain fake `game`) the page is alone and always acts (`_nodeActing(false)` makes it a non-acting sibling),
// there is no socket and no hooks, and every read goes to the globals AT CALL TIME.
import { sync, createPage, createModule } from "../shared/sync/index.mjs";
import { createLeases } from "../shared/sync/lease.mjs";
import { createDocWrite } from "../shared/sync/doc-write.mjs";
import { MODULE_ID } from "../constants.mjs";

const ROLES = Object.freeze({
  activeGM: "activeGM",
  // this user while it is a GM: the role is "mine" on exactly one page of each GM user (its acting page)
  jobs: { owner: () => (globalThis.game?.user?.isGM ? globalThis.game.userId ?? globalThis.game.user.id : null) }
});

/** Foundry proper: `game` is the client's Game instance (node tests build plain objects: no false positive). */
export function inFoundry() {
  const G = globalThis.foundry?.Game, g = globalThis.game;
  if (typeof G !== "function" || !g || typeof g !== "object") return false;
  return g instanceof G && !!g.socket;
}

let lib = null, nodeActing = null, initSeen = false;
globalThis.Hooks?.once?.("init", () => { initSeen = true; });

/** The library's handles for this module (built once: in Foundry at init by module.mjs, in node at first use). Throws before init. */
export function syncLib() {
  if (lib) return lib;
  if (inFoundry()) {
    if (!initSeen && !globalThis.game?.ready && !globalThis.game?.users) throw new Error(`${MODULE_ID}: the sync library is built at init`);
    lib = sync(MODULE_ID);
  } else {
    const io = nodeIO();
    const pg = createPage(io, { channel: null });
    const acting = () => (nodeActing === null ? true : nodeActing);
    Object.assign(pg, { acting: async () => acting(), actingNow: acting, confirm: async () => acting() });
    lib = createModule({ io, page: pg, ns: MODULE_ID, tickMs: 0 });
  }
  for (const [name, policy] of Object.entries(ROLES)) if (!lib.role.has(name)) lib.role.define(name, policy);
  return lib;
}
/** node tests only: null = alone and acting (default); false = this page is a non-acting sibling; true = acting. */
export function _nodeActing(v) { nodeActing = v === null || v === undefined ? null : !!v; try { lib?.role.refresh(); } catch { /* not built */ } }
/** node tests only: forget the built library. */
export function _resetSync() { lib = null; nodeActing = null; }

const rid = (n = 16) => { let s = ""; while (s.length < n) s += Math.random().toString(36).slice(2); return s.slice(0, n); };

/** The io of a node test: the fake game's users at call time; no socket, no hooks, no queries. */
function nodeIO() {
  const g = () => globalThis.game;
  return {
    get userId() { return g()?.user?.id ?? g()?.userId ?? null; },
    now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (t) => clearTimeout(t), randomID: rid,
    serverNow: () => Date.now(), mono: () => globalThis.performance?.now?.() ?? Date.now(), online: () => true, sceneId: () => null,
    deletion: () => { const FD = globalThis.foundry?.data?.operators?.ForcedDeletion; return typeof FD === "function" ? new FD() : null; },
    doc: (ref) => (ref && typeof ref.update === "function" ? { id: ref.uuid ?? ref.id ?? "doc", read: () => ref._source ?? ref, update: (c, o) => ref.update(c, o) } : null),
    users: () => { const u = g()?.users; try { return !u ? [] : u.contents ? [...u.contents] : typeof u.values === "function" ? [...u.values()] : typeof u[Symbol.iterator] === "function" ? [...u] : []; } catch { return []; } },
    user: (id) => { try { return g()?.users?.get?.(id) ?? null; } catch { return null; } },
    socket: null, hooks: null, session: null, trace: null,
    registerQuery: (name, fn) => { const C = (globalThis.CONFIG ??= {}); (C.queries ??= {})[name] = fn; },
    query: async () => { throw new Error("timeout"); }
  };
}

/* ------------------------------------------------------------------ S1 page */

/**
 * page: this page load (S1).
 *   id          the library's page id (randomID(16)); null before the library is built (before init)
 *   actingNow() the one acting page of this user (false in doubt: before init, during the 1.5 s settle window)
 *   acting()    Promise of the same after the settle window
 *   confirm()   Promise<boolean>: still the acting page, checked NOW with a round trip to the user's other pages (D20). A page
 *               that was frozen learns here that a sibling declared it gone. Also drains the events queued while frozen.
 *   loadMark()  a token of this page's load AS ITS SIBLINGS SEE IT: it changes when a sibling declared this page dead and it
 *               rejoined (a frozen or cut-off page, S1 D3). Work claimed under one mark must not go on under another.
 *   liveSibling(pageId)  that page id is this page or a live sibling page of this user (S1); false before the settle window
 *   onChange(fn) fn({acting, peers}); -> off()
 */
export const page = Object.freeze({
  get id() { try { return syncLib().page.id; } catch { return null; } },
  actingNow: () => { try { return syncLib().page.actingNow(); } catch { return false; } },
  acting: async () => { try { return await syncLib().page.acting(); } catch { return false; } },
  confirm: async () => { try { return await syncLib().page.confirm(); } catch { return false; } },
  loadMark: () => { try { const p = syncLib().page; return `${p.id}:${p.election?.born ?? p.born}`; } catch { return null; } },
  liveSibling: (id) => {
    try {
      const p = syncLib().page;
      if (!id) return false;
      if (id === p.id) return true;
      return p.peers().some((x) => x.id === id);
    } catch { return false; }
  },
  stale: () => { try { return !!syncLib().page.stale?.(); } catch { return false; } },
  epoch: () => { try { return Number(syncLib().page.epoch?.()) || 0; } catch { return 0; } },
  onChange: (fn) => { try { return syncLib().page.onChange(fn); } catch { return () => {}; } }
});

/* ------------------------------------------------------------------ S2 roles */

/**
 * role.mineNow(name): this page holds the role now ("jobs": this GM user's acting page; "activeGM": the active GM's acting page).
 * role.mine(name): Promise of the same after the settle window.
 * role.duty(name, fn): fn() on the page that BECOMES the holder (its own start-up after the settle window included, a crashed or
 *   closed acting tab, a thawed tab that lost the role to a sibling). fn must be idempotent. -> off()
 * role.onChange(name, fn): fn({userId, mine}) when the holder or "mine" changed. -> off()
 */
/** node tests: the role rule on the fake game (no users list needed): a GM page, acting; activeGM also the active GM when one is set */
function nodeMine(name) {
  const g = globalThis.game, acting = nodeActing === null ? true : nodeActing;
  if (!g?.user?.isGM || !acting) return false;
  if (name === "activeGM") { const a = g.users?.activeGM; return !a || a.id === g.user.id; }
  return true;
}

export const role = Object.freeze({
  mineNow(name) { if (!inFoundry()) return nodeMine(name); try { return syncLib().role.isMineNow(name); } catch { return false; } },
  async mine(name) { if (!inFoundry()) return nodeMine(name); try { return await syncLib().role.isMine(name); } catch { return false; } },
  duty(name, fn) {
    try {
      const d = syncLib().role.duty(name, { catchUp: async () => { try { await fn(); } catch (e) { console.warn(`${MODULE_ID} | ${name} catch-up`, e); } } });
      return () => d.stop();
    } catch { return () => {}; }
  },
  onChange(name, fn) { try { return syncLib().role.onChange(name, fn); } catch { return () => {}; } }
});

/**
 * FENCE before work that must not run twice (an ingest step, a paid send): this page still holds `name`, checked NOW with a round
 * trip to the user's other pages (page.confirm, D20). confirm() answers false in the round in which it drops a sibling that did not
 * answer (a frozen one) although this page still acts: asked again (at most 3 rounds) while this page holds the role (as IPU D42,
 * maps D46). -> Promise<boolean>
 */
export async function confirmRole(name) {
  for (let round = 0; round < 3; round++) {
    if (!role.mineNow(name)) return false;
    let ok; try { ok = await syncLib().page.confirm(); } catch { return false; }
    if (ok) return role.mineNow(name);
  }
  return false;
}

/* ------------------------------------------------------------------ S7 lease */

/**
 * A lease factory (S7): make(doc, path, {ttl, settleMs}) -> the library's lease; doc = any {read(), update(changes, options)}.
 * Foundry: the module's library handles (this page). Node tests: EVERY CALL is its own page (a module instance imported twice = two
 * clients of one GM, as the tests did before): its id is listed as a live sibling for the others until make.kill() (a crashed tab).
 */
export function leaseFactory() {
  if (inFoundry()) return Object.assign((doc, path, opts) => syncLib().lease(doc, path, opts), { get pageId() { return page.id; }, kill() {} });
  const reg = (globalThis.__aigenNodePages ??= new Set());
  const id = rid();
  reg.add(id);
  const io = nodeIO();
  const pg = {
    id, born: Date.now(), acting: async () => true, actingNow: () => true, stale: () => false,
    peers: () => [...reg].filter((x) => x !== id).map((x) => ({ id: x, born: 0 })),
    mark: (o = {}) => ({ ...o, msPage: id }), isOwn: (o) => !!o && o.msPage === id
  };
  const make = createLeases({ io, page: pg, docWrite: createDocWrite({ io, page: pg }) });
  return Object.assign((doc, path, opts) => make(doc, path, opts), { pageId: id, kill: () => reg.delete(id) });
}

/**
 * The clock of the leases: the library io's serverNow (0.2.2, D51: the server's EPOCH ms = world.lastPlayed + game.time.serverTime),
 * so a lease written here and judged by the library compare the same clock. In Foundry NaN while that clock is unknown (before
 * setupGame / the first sync): never this computer's Date.now() (R4-32); a caller then writes nothing. Date.now() in node.
 */
export function serverNow() {
  if (!inFoundry()) return Date.now();
  try { const t = globalThis.MoinenSync?.io?.serverNow?.(); return typeof t === "number" ? t : NaN; } catch { return NaN; }
}
