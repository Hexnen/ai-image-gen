// C6 (2026-11-30) seam, stage 5 (2026-12-01): the module's ONE listener and sender on `module.<id>`, a thin adapter over the
// moinen-sync S4 `bus` (sync/lib.mjs). Messages travel in the library's envelope {ms:"bus", t, page, boot, n, body}: this page's
// own messages are dropped by PAGE (a sibling tab of the same GM still hears them), and Foundry's replay of socket events that came
// before "ready" (F15) is dropped by the envelope number. A listener still gets (msg, senderId): msg = {type, ...body} as before;
// senderId is set by Foundry's server, so it cannot be forged.
// PROTOCOL CHANGE: a page of the old version neither understands the envelope nor is heard by a new page: reload every client.
// Node tests (no Foundry): the C6 raw router on game.socket (no envelope), unchanged.
import { MODULE_ID } from "../constants.mjs";
import { inFoundry, syncLib } from "./lib.mjs";

const CHANNEL = `module.${MODULE_ID}`;
const handlers = new Map();   // node only: type -> Set(fn)
let listening = false;

function dispatch(msg, senderId) {
  const fns = handlers.get(msg?.type);
  if (fns) for (const fn of [...fns]) fn(msg, senderId);
}

/** Listen for messages of one `type`: fn(msg, senderId), msg = {type, ...body}. -> off(). */
export function busOn(type, fn) {
  if (inFoundry()) {
    const off = syncLib().bus.on(type, (body, ctx) => fn({ ...(body && typeof body === "object" ? body : {}), type }, ctx?.sender ?? null));
    return () => off();
  }
  let set = handlers.get(type);
  if (!set) handlers.set(type, (set = new Set()));
  set.add(fn);
  if (!listening && globalThis.game?.socket?.on) { game.socket.on(CHANNEL, dispatch); listening = true; }
  return () => set.delete(fn);
}

/**
 * Send `{type, ...body}`. to: "all" (every other page, this user's sibling pages included) | "gms" (the active GM users; nothing is
 * sent when there is none) | [userId]. This page never hears its own message. Returns false when there was nobody to send to.
 */
export function busEmit(type, body = {}, { to = "all" } = {}) {
  let recipients = null;
  if (to === "gms") recipients = (game.users?.filter?.((u) => u.isGM && u.active) ?? []).map((u) => u.id);
  else if (Array.isArray(to)) recipients = to;
  if (recipients && !recipients.length) return false;
  if (inFoundry()) {
    syncLib().bus.emit(type, { ...body }, { to: recipients ?? "all" });
    return true;
  }
  const msg = { type, ...body };
  if (recipients) game.socket?.emit?.(CHANNEL, msg, { recipients });
  else game.socket?.emit?.(CHANNEL, msg);
  return true;
}
