// UX phase 4 (I-4): the name a recipe shows: the GM's own, else the starter's (or Własny's) localized name.
import { loc as L } from "../ui-kit/util.mjs";

export function recipeName(r) {
  if (!r) return "";
  if (r.name) return r.name;
  if (r.id === "custom") return L("AIIMG.Recipes.Custom");
  const k = `AIIMG.Recipes.Starter.${r.starter ?? r.id}`;
  return game.i18n.has(k) ? L(k) : r.id;
}
