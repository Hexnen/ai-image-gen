// C6 (2026-11-30), seam for moinen-sync S4 `bus`: the module's ONE game.socket listener and sender on `module.<id>`.
// Messages keep their shape `{type, ...body}` (no envelope change, so mixed old/new clients still understand each
// other); a listener gets (msg, senderId) exactly as game.socket.on gave them. Foundry's server sets senderId, so it
// cannot be forged. At the migration stage the moinen-sync `bus` primitive (envelope, page filter, from:) replaces this.
import { MODULE_ID } from "../constants.mjs";

const CHANNEL = `module.${MODULE_ID}`;
const handlers = new Map();   // type -> Set(fn)
let listening = false;

function dispatch(msg, senderId) {
  const fns = handlers.get(msg?.type);
  if (fns) for (const fn of [...fns]) fn(msg, senderId);
}

/** Listen for messages of one `type`. The socket listener is attached once, on the first call that finds a socket. */
export function busOn(type, fn) {
  let set = handlers.get(type);
  if (!set) handlers.set(type, (set = new Set()));
  set.add(fn);
  if (!listening && globalThis.game?.socket?.on) { game.socket.on(CHANNEL, dispatch); listening = true; }
  return () => set.delete(fn);
}

/**
 * Send `{type, ...body}`. to: "all" (every other client) | "gms" (the active GM users; nothing is sent when there is
 * none) | [userId]. The server delivers to every socket of a recipient user, also the sender's own other tabs.
 * Returns false when there was nobody to send to.
 */
export function busEmit(type, body = {}, { to = "all" } = {}) {
  let recipients = null;
  if (to === "gms") recipients = (game.users?.filter?.((u) => u.isGM && u.active) ?? []).map((u) => u.id);
  else if (Array.isArray(to)) recipients = to;
  if (recipients && !recipients.length) return false;
  const msg = { type, ...body };
  if (recipients) game.socket?.emit?.(CHANNEL, msg, { recipients });
  else game.socket?.emit?.(CHANNEL, msg);
  return true;
}
