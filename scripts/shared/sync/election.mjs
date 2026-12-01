// S1 core: one acting page per user (sync-primitives.md §4 S1). Generalised from moinens-talking-heads/scripts/tab-leader.mjs
// (TabElection), changed as little as possible. No Foundry globals: page.mjs wires it to a socket.
//
// Foundry facts it rests on (verified in v14 build 363):
//   F3 [K] dist/server/sockets.mjs handleCustomSocket: with `recipients: [userId]` the server sends to EVERY socket of that user,
//          the sender's own socket included; the third argument is the sender's user id, stamped by the server (trustworthy).
//          page.mjs sends with recipients = [own user], so only this user's pages hear the protocol; the own echo is dropped by id.
//   F12 [K] client/documents/collections/users.mjs #handleUserActivity: presence is per USER and a page never gets
//          `userConnected` for its own user ("if ( user.isSelf ) return" before the active check). Closing one of two pages gives
//          no event at all: liveness of sibling pages comes only from this protocol.
//
// Protocol (all messages { ms: "page", t, user, id, born, ... } between pages of ONE user):
//   hello {prev?, again?}  on start, after a socket reconnect, back from the page cache, and every WATCH_MS ("again": a lost
//                          message must not leave a page alone forever). `prev`: the id of the previous load of this browser tab
//                          (sessionStorage), sent so the siblings ping that page at once (a reload: it is gone; a duplicated
//                          tab: it is alive and answers). Never dropped on the hint alone (soundpads' duplicate-tab lesson).
//   here {to}              the answer to hello: the sender learns its siblings and their load times.
//   ping {to, nonce} / pong {to, nonce}   liveness; no pong within PING_MS (ping sent twice) = gone (crash, freeze, cut network).
//   bye                    pagehide (best effort; F13 [W]: not guaranteed on a crash).
//   gone {to, of}          "I declared your load `of` dead": a page that was frozen or cut off and speaks again with the same load time
//                          is told so and rejoins as a NEW page (load time = now). The role never flips back to it, so a stale
//                          leader cannot resume a duty that its sibling took over (bughunt R5-01/R5-04: a lease without liveness).
// The acting page is the OLDEST live page (born, then id); a page opened or reloaded later never takes over.
// Stale pages (stage 1b D19) rank after every fresh one. A page is stale after a socket REconnect: Foundry does not reload
// it when the gap was under 5 s (client/game.mjs:530-536 [K]) and nothing resends the document and setting broadcasts it
// missed meanwhile (socket.io gives the new connection nothing of the old one [W]), so its copy of the world may be old
// until a reload. Its messages carry `stale: true`; it acts only when no fresh sibling is alive.
// Hidden pages answer at once: messages, not their (throttled) timers, carry liveness [W: browsers do not throttle socket events].

export const SETTLE_MS = 1500;
export const PING_MS = 2000;
export const WATCH_MS = 5000;
export const CONFIRM_MS = 250;

/** The acting page among [{id, born, stale}]: a fresh page before a stale one (stage 1b D19), then the oldest, ties by id. */
export function leaderOf(pages) {
  let best = null;
  const rank = (p) => (p.stale ? 1 : 0);
  for ( const p of pages ) {
    if ( !best || rank(p) < rank(best) || (rank(p) === rank(best) && (p.born < best.born || (p.born === best.born && p.id < best.id))) ) best = p;
  }
  return best;
}

export class PageElection {
  /**
   * @param {object} o
   * @param {string} o.id         this page's random id (one per load)
   * @param {string|null} o.prevId the id of the previous load of this tab, if any
   * @param {number} o.born       this page's load time (ms)
   * @param {string} o.user       this page's user id
   * @param {Function} o.emit     (message) => void, to every page of this user (own echo is ignored)
   * @param {Function} [o.onChange] ({acting, peers}) after a decision that changed the acting state or the set of pages
   */
  constructor({ id, prevId = null, born, user, emit, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout,
    settleMs = SETTLE_MS, pingMs = PING_MS, watchMs = WATCH_MS, trace = null, onChange = () => {} }) {
    Object.assign(this, { id, prevId, born, user, emit, now, setTimer, clearTimer, settleMs, pingMs, watchMs, trace, onChange });
    this.peers = new Map();    // sibling id -> { born, seen }
    this.dropped = new Map();  // sibling id declared dead -> { born, at }
    this.pings = new Map();    // nonce -> done(alive)
    this.pingTo = new Map();   // nonce -> the pinged sibling's id
    this.helloAt = null;
    this.waiters = [];
    this.nonce = 0;
    this.current = false;      // the last decision
    this.decided = false;      // false until the first decision after the settle window
    this.ver = 0;              // bumped on every change of the page set
    this.dirty = true;         // the page set changed since the last onChange
    this.resolving = null;
    this.confirming = null;
    this.confirmed = null;     // {ver, at} of the last successful confirm()
    this.watch = null;
    this.stopped = false;
    this.stale = false;        // reconnected since load: its world copy may lack missed broadcasts (D19)
    this.connects = 0;         // socket reconnects since load: what was sent to this page in between is lost (F18)
    this.byeWait = new Map();  // sibling id -> when its fast (BroadcastChannel) bye came, until its socket bye follows
  }

  #say(t, extra = {}) {
    if ( this.stopped && t !== "bye" ) return;
    this.emit({ ms: "page", t, user: this.user, id: this.id, born: this.born, ...(this.stale ? { stale: true } : {}), ...extra });
  }
  #log(kind, extra = {}) { this.trace?.push({ page: this.id, kind: `page.${kind}`, ...extra }); }

  /** Start: hello, the settle window, the watch loop. */
  start() {
    if ( this.helloAt !== null ) return;
    this.helloAt = this.now();
    this.#say("hello", this.prevId ? { prev: this.prevId } : {});
    this.setTimer(() => { if ( !this.stopped ) this.resolve(); }, this.settleMs);
    const waiters = this.waiters.splice(0);
    for ( const w of waiters ) this.#wait(w);
    this.#arm();
  }

  #arm() {
    if ( this.watchMs > 0 && !this.stopped ) this.watch = this.setTimer(() => this.#tick(), this.watchMs);
  }

  #tick() {
    if ( this.stopped ) return;
    const now = this.now();
    this.#say("hello", { again: true });
    // a sibling that answered nothing for three watch periods is gone (its "here" answers refresh `seen`)
    for ( const [id, p] of this.peers ) if ( now - p.seen > 3 * this.watchMs ) this.#drop(id, p.born, "silent");
    for ( const [id, d] of this.dropped ) if ( now - d.at > 6 * this.watchMs ) this.dropped.delete(id);
    if ( this.decided ) this.resolve();   // a non-acting page pings the acting one: a dead leader is found without a caller
    this.#arm();
  }

  /** A socket reconnect (F14 [W]: messages sent while cut off are lost): verdicts made while cut off are worthless. */
  reconnected() {
    if ( this.stopped ) return;
    this.dropped.clear();
    if ( this.helloAt === null ) return this.start();
    this.connects++;
    if ( !this.stale ) {
      // D19: what it missed while cut off is not resent: rejoin as a stale page (a fresh sibling acts from now on)
      this.stale = true;
      this.born = Math.max(this.now(), this.born + 1);
      this.#log("stale", { born: this.born });
      this.#say("hello");
      this.#changed("stale");
      return;
    }
    this.#say("hello");
  }

  /** Back from the browser's page cache: it said bye on pagehide, so it rejoins as the youngest page. */
  shown() {
    if ( !this.stopped ) return this.reconnected();
    this.stopped = false;
    this.dropped.clear();
    this.born = Math.max(this.now(), this.born + 1);
    this.#say("hello");
    this.#arm();
    this.#changed("shown");
  }

  /** pagehide: tell the siblings, stop answering. */
  bye() {
    if ( this.stopped ) return;
    this.#say("bye");
    this.stop();
  }

  stop() {
    this.stopped = true;
    if ( this.watch ) this.clearTimer(this.watch);
    for ( const done of [...this.pings.values()] ) done(false);
  }

  /** A protocol message; `senderId` is the user id the server stamped on it (F3). */
  receive(msg, senderId, { local = false } = {}) {
    if ( this.stopped || !msg || typeof msg !== "object" || msg.ms !== "page" || typeof msg.t !== "string" ) return;
    if ( senderId !== this.user || msg.user !== this.user || typeof msg.id !== "string" || msg.id === this.id ) return;
    if ( msg.to !== undefined && msg.to !== this.id ) return;   // addressed to a sibling
    if ( msg.t === "bye" ) {
      // the fast bye (BroadcastChannel, `local`) overtakes what the page sent on the socket before it: confirm() waits for
      // the socket bye too, so a sibling's last "run"/"ran" (rpc, D17) has arrived before this page takes its work over
      if ( local && this.peers.has(msg.id) ) this.byeWait.set(msg.id, this.now());
      else if ( !local ) this.byeWait.delete(msg.id);
      if ( this.peers.delete(msg.id) ) {
        // a ping to it in flight (an acting check, a confirm) ends now: waiting out pingMs would keep this page from acting
        for ( const [nonce, to] of this.pingTo ) if ( to === msg.id ) this.pings.get(nonce)?.(false);
        this.#changed("bye", { from: msg.id });
      }
      return;
    }
    if ( msg.t === "gone" ) { if ( Number(msg.of) === this.born ) this.#reborn(msg.id); return; }   // stale verdicts on an older load time are ignored
    const born = Number(msg.born);
    if ( !Number.isFinite(born) ) return;
    const d = this.dropped.get(msg.id);
    if ( d && d.born === born ) {   // a page declared dead speaks again with the same load time: it must rejoin as a new page
      this.#say("gone", { to: msg.id, of: born });
      return;
    }
    if ( d ) this.dropped.delete(msg.id);
    const p = this.peers.get(msg.id);
    const stale = msg.stale === true;
    this.peers.set(msg.id, { born, seen: this.now(), stale });
    if ( !p || p.born !== born || p.stale !== stale ) this.#changed("peer", { from: msg.id, born });
    if ( msg.t === "hello" ) {
      this.#say("here", { to: msg.id });
      if ( typeof msg.prev === "string" && msg.prev !== this.id && this.peers.has(msg.prev) ) this.#probe(msg.prev);
    } else if ( msg.t === "ping" ) this.#say("pong", { to: msg.id, nonce: msg.nonce });
    else if ( msg.t === "pong" ) this.pings.get(msg.nonce)?.(true);
  }

  /** A sibling declared this page dead (it was frozen or cut off): rejoin as the youngest page. */
  #reborn(by) {
    this.born = Math.max(this.now(), this.born + 1);
    this.#log("reborn", { by, born: this.born });
    this.#say("hello");
    this.#changed("reborn");
  }

  #probe(id) {
    const born = this.peers.get(id)?.born;
    this.ping(id).then((alive) => { if ( !alive && this.peers.get(id)?.born === born ) this.#drop(id, born, "prev"); });
  }

  #drop(id, born, why) {
    this.peers.delete(id);
    this.dropped.set(id, { born, at: this.now() });
    this.#log("drop", { peer: id, why });
    this.#say("gone", { to: id, of: born });
    this.#changed("drop", { peer: id });
  }

  #changed(why, extra = {}) {
    this.ver++;
    this.dirty = true;
    this.#log("change", { why, ...extra });
    if ( this.decided ) this.resolve();
  }

  #wait(resolve) {
    const left = this.helloAt + this.settleMs - this.now();
    if ( left <= 0 ) resolve(); else this.setTimer(resolve, left);
  }

  /** Resolves once this page's siblings have had time to answer its hello. */
  settled() {
    return new Promise((resolve) => { if ( this.helloAt === null ) this.waiters.push(resolve); else this.#wait(resolve); });
  }

  /** Is the sibling page alive? (answers within pingMs; the ping is sent twice, at 0 and pingMs/2, so one lost message
   *  is not a death sentence) */
  ping(to) {
    if ( this.stopped ) return Promise.resolve(false);
    const nonce = `${this.id}:${++this.nonce}`;
    return new Promise((resolve) => {
      const done = (alive) => {
        if ( !this.pings.has(nonce) ) return;
        this.pings.delete(nonce); this.pingTo.delete(nonce); this.clearTimer(timer); this.clearTimer(again); resolve(alive);
      };
      const timer = this.setTimer(() => done(false), this.pingMs);
      const again = this.setTimer(() => { if ( this.pings.has(nonce) ) this.#say("ping", { to, nonce }); }, this.pingMs / 2);
      this.pings.set(nonce, done);
      this.pingTo.set(nonce, to);
      this.#say("ping", { to, nonce });
    });
  }

  /** Decide now (coalesced): true on exactly one live page of this user. */
  resolve() {
    if ( !this.resolving ) this.resolving = this.#decide().finally(() => { this.resolving = null; });
    return this.resolving;
  }

  async #decide() {
    for ( ;; ) {
      if ( this.stopped ) return this.#set(false);
      const ver = this.ver;
      const lead = leaderOf([{ id: this.id, born: this.born, stale: this.stale }, ...[...this.peers].map(([id, p]) => ({ id, born: p.born, stale: p.stale }))]);
      let acting;
      if ( lead.id === this.id ) acting = true;
      else if ( await this.ping(lead.id) ) acting = false;
      else {
        if ( this.peers.get(lead.id)?.born === lead.born ) this.#drop(lead.id, lead.born, "ping");
        continue;
      }
      if ( ver !== this.ver ) continue;   // the page set changed while we waited: decide again
      return this.#set(acting);
    }
  }

  #set(acting) {
    const changed = !this.decided || acting !== this.current;
    this.current = acting;
    this.decided = true;
    if ( changed ) this.#log("acting", { acting });
    if ( changed || this.dirty ) {
      this.dirty = false;
      try { this.onChange({ acting, peers: this.list() }); } catch ( e ) { console.warn("moinen-sync | page onChange", e); }
    }
    return acting;
  }

  /**
   * Is this page STILL the acting page, checked with a round trip to every sibling right now (not the last decision)?
   * For work that must not run twice (rpc requests a sibling may take over: stage 1b D17). A page that was frozen or cut off
   * learns here that a sibling declared it gone: the sibling answers the ping with "gone" (never a pong), which reaches this
   * page before anything else from that sibling (one link, FIFO), so the page is reborn as the youngest and answers false.
   * A sibling that answers nothing within pingMs is dropped (the same verdict as everywhere else). A success stays good for
   * CONFIRM_MS of this page's clock while the page set is unchanged: a freeze moves the clock on, so it never outlives one.
   */
  async confirm() {
    if ( this.stopped ) return false;
    await this.settled();
    // a sibling that said bye on the BroadcastChannel: wait (at most pingMs) for its socket bye, which comes after its last
    // socket messages (one link, FIFO)
    for ( const [id, at] of this.byeWait ) if ( this.now() - at > this.pingMs ) this.byeWait.delete(id);
    while ( this.byeWait.size && !this.stopped ) {
      await new Promise((r) => this.setTimer(r, 25));
      for ( const [id, at] of this.byeWait ) if ( this.now() - at > this.pingMs ) this.byeWait.delete(id);
    }
    // one task first: events queued before this one (a thawed tab runs its backlog one task at a time: a new sibling's hello,
    // the broadcast of its write) are handled before the check reads the page set (property seed 717)
    await new Promise((r) => this.setTimer(r, 0));
    if ( this.stopped ) return false;
    const now = this.now();
    if ( this.confirmed && this.confirmed.ver === this.ver && now - this.confirmed.at < CONFIRM_MS && this.current ) return !this.stopped;
    if ( !this.confirming ) {
      this.confirming = (async () => {
        const ver = this.ver, t0 = this.now();
        const peers = this.list();
        const alive = await Promise.all(peers.map((p) => this.ping(p.id)));
        peers.forEach((p, i) => { if ( !alive[i] && this.peers.get(p.id)?.born === p.born ) this.#drop(p.id, p.born, "confirm"); });
        const acting = await this.resolve();
        // a slow round trip means this page may have been frozen after its ping went out: the pong was sent before a
        // sibling's verdict that this page is gone may have followed (seed 324 of the property test): ask again
        const quick = this.now() - t0 < this.pingMs / 2;
        const ok = acting && !this.stopped && alive.every(Boolean) && ver === this.ver && quick;
        if ( ok ) this.confirmed = { ver: this.ver, at: this.now() };
        return ok;
      })().finally(() => { this.confirming = null; });
    }
    return this.confirming;
  }

  /** True on exactly one live page of this user (waits for the settle window). */
  async acting() {
    await this.settled();
    return this.resolve();
  }

  /** The last decision without waiting; false until the first decision (in doubt, do nothing: catchUp makes up for it). */
  actingNow() { return this.decided && this.current && !this.stopped; }

  /** Known sibling pages [{id, born}]. */
  list() { return [...this.peers].map(([id, p]) => ({ id, born: p.born, ...(p.stale ? { stale: true } : {}) })); }
}
