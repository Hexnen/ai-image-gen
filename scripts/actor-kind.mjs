// What an actor type's token pictures: a character (a face to frame) or a thing (a vehicle, a challenge, a hazard...).
// 2026-12-09 (real run of 6 vehicle tokens: every one got "head and shoulders" in its prompt and an NPC portrait frame):
// the derived token prompt hint and the Tokenizer frame default follow the actor type. Pure (node tests).
//
// Kinds:
//   "character": people and creatures (Invincible: superhero, npc, minions; dnd5e / pf2e / most systems: character, npc,
//                pc, monster...): head and shoulders, framed by Tokenizer as before.
//   "object":    things known to be no face (Invincible: vehicle, challenge; vehicle / hazard / trap / loot... elsewhere):
//                the whole subject from above, centred; no frame by default.
//   "other":     a type this list does not know (another system's own word): the whole subject, centred; no frame by default.

/** Actor types that are a character (a face): head-and-shoulders token, framed. */
export const CHARACTER_TYPES = Object.freeze([
  "character", "characters", "pc", "npc", "npcs", "player", "hero", "heroes", "superhero", "villain", "minion", "minions",
  "henchman", "henchmen", "follower", "companion", "familiar", "creature", "monster", "enemy", "ally", "adversary", "nemesis",
  "boss", "mook", "mooks", "agent", "investigator", "personality", "person", "human", "animal", "beast"
]);

/** Actor types that are a thing seen from above (no face). */
export const OBJECT_TYPES = Object.freeze([
  "vehicle", "vehicles", "ship", "starship", "spaceship", "mech", "mecha", "car", "challenge", "hazard", "trap", "obstacle",
  "loot", "container", "object", "structure", "building", "base", "headquarters", "hq", "siege", "army", "group", "party",
  "encounter", "environment", "terrain", "location", "settlement", "stronghold", "drone"
]);

const CHARS = new Set(CHARACTER_TYPES);
const OBJS = new Set(OBJECT_TYPES);

/** "invincible.Actor.vehicle" / "invincible.Actor.vehicle.token" / "vehicle" -> "vehicle" ("" when not an actor key). */
export function actorTypeOf(keyOrType) {
  const s = String(keyOrType ?? "");
  if (!s.includes(".")) return s;
  const parts = s.split(".");
  return parts[1] === "Actor" ? parts[2] ?? "" : "";
}

/** The kind of an actor type (or type key): "character" | "object" | "other". */
export function actorKindOf(keyOrType) {
  const t = actorTypeOf(keyOrType).toLowerCase();
  if (CHARS.has(t)) return "character";
  if (OBJS.has(t)) return "object";
  return "other";
}

/** The derived token's framing hint before 2026-12-09 (every actor type); still the character one. */
export const LEGACY_TOKEN_PROMPT_HINT = "Framed as a map token: head and shoulders, centred, filling a square frame, plain simple background.";

/** Framing hint appended to a derived token's prompt, by kind. */
export const TOKEN_PROMPT_HINTS = Object.freeze({
  character: LEGACY_TOKEN_PROMPT_HINT,
  object: "Framed as a map token: the whole subject in full, seen from above, centred, filling a square frame, plain simple background.",
  other: "Framed as a map token: the whole subject in full, centred, filling a square frame, plain simple background."
});

/** The hint a token of this actor type (or type key) gets. */
export const tokenHintFor = (keyOrType) => TOKEN_PROMPT_HINTS[actorKindOf(keyOrType)];

/**
 * A saved token template still carrying the OLD default hint word for word, for a type whose hint is now different: the
 * template with the new hint in its place; null = leave it (own words, or a character type whose hint did not change).
 */
export function migratedTokenTemplate(tpl, keyOrType) {
  const s = String(tpl ?? "");
  const hint = tokenHintFor(keyOrType);
  if (hint === LEGACY_TOKEN_PROMPT_HINT || !s.includes(LEGACY_TOKEN_PROMPT_HINT)) return null;
  return s.replace(LEGACY_TOKEN_PROMPT_HINT, hint);
}

/** Tokenizer frame by default for this actor type (characters yes, things no); the GM may change it per type and per run. */
export const frameDefaultFor = (keyOrType) => actorKindOf(keyOrType) === "character";
