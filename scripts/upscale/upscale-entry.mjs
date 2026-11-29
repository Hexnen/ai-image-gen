// Upscale: lekkie wejścia (bez ładowania okna i workera, dopóki MG nie kliknie): `upscaleEnabled` dla pozycji „Upscale”
// w menu portretu arkusza (portrait-menu.mjs) i przyciski w HUD tokenu / kafelka. Widoczne, gdy typ obrazu ma w zakładce Upscale włączone
// „Przycisk Upscale” (domyślnie włączone) i obraz jest prawdziwym plikiem (nie ikona SVG, nie film).
import { MODULE_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { tokenKeyOf } from "../history-core.mjs";
import { TILE_TYPE_KEY } from "../tile/tile-core.mjs";
import { isVideoPath, UPSCALE_TYPE_KEY } from "./upscale-core.mjs";

const realImage = (p) => !!p && !/^icons\/svg\//.test(p) && !/\.svg$/i.test(p) && !isVideoPath(p);

/** Typ, którego zakładka Upscale dotyczy dokumentu (jak targetFor w upscale-flow.mjs, bez jego importów). */
export function upscaleTypeKey(doc, field = "img") {
  const dn = doc?.documentName;
  if (dn === "Scene") return UPSCALE_TYPE_KEY;
  if (dn === "Tile") return TILE_TYPE_KEY;
  if (dn === "Token") return doc.actor ? tokenKeyOf(resolveTypeKey(doc.actor)) ?? resolveTypeKey(doc.actor) : UPSCALE_TYPE_KEY;
  const key = resolveTypeKey(doc);
  return field === "prototypeToken.texture.src" ? tokenKeyOf(key) ?? key : key;
}

/** Czy pokazać przycisk Upscale (MG, typ z włączonym przyciskiem, prawdziwy obraz). */
export function upscaleEnabled(doc, field = "img") {
  if (!game.user?.isGM || !doc) return false;
  const key = upscaleTypeKey(doc, field);
  if (!key) return false;
  try { return getConfig(key).upscale?.enabled !== false; } catch { return false; }
}

const open = (doc, field) => import("./upscale-app.mjs").then((m) => m.UpscaleApp.open({ doc, field })).catch((e) => console.error(`${MODULE_ID} | upscale`, e));

/** HUD tokenu / kafelka: przycisk w prawej kolumnie. */
function hudButton(hud, html) {
  if (!game.user?.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const doc = hud?.document ?? hud?.object?.document;
  if (!root || !doc || !realImage(doc.texture?.src) || !upscaleEnabled(doc, "texture.src")) return;
  const col = root.querySelector(".col.right") ?? root.querySelector(".col.left");
  if (!col || col.querySelector(".aiimg-upscale-hud")) return;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "control-icon aiimg-upscale-hud";
  const label = game.i18n.localize("AIIMG.Upscale.Button");
  b.dataset.tooltip = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = '<i class="fa-solid fa-up-right-and-down-left-from-center" inert></i>';
  b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); open(doc, "texture.src"); });
  col.append(b);
}

let registered = false;
/** Hooki HUD (init; działają tylko dla MG). */
export function registerUpscaleHud() {
  if (registered) return;
  registered = true;
  Hooks.on("renderTokenHUD", hudButton);
  Hooks.on("renderTileHUD", hudButton);
}
