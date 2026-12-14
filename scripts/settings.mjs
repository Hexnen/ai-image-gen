import { MODULE_ID, PROVIDER_IDS, MIGRATED_CLIENT, MIGRATED_WORLD } from "./constants.mjs";
import { SLOTS, slotKey } from "./batch/record.mjs";
import { syncOptimizerProfile } from "./optimize.mjs";
import { DEFAULT_MODEL as ENHANCE_DEFAULT_MODEL, DEFAULT_EFFORT as ENHANCE_DEFAULT_EFFORT, EFFORTS } from "./enhance/anthropic.mjs";
import { registerBuildSettings } from "./build/build-settings.mjs";
import { normalizeApiKey } from "./key-check.mjs";
import { vaultKey, MIGRATED_FLAG, FOLLOW_STORE } from "./key-vault.mjs";
import { registerPortraitSetting } from "./parallax/portrait.mjs";
import { registerTokenSettings } from "./parallax/token-parallax.mjs";
import { registerDepthIndexSetting } from "./depth/depth-index.mjs";
import { TIER_SETTING } from "./tiers.mjs";
import { STYLES_SETTING } from "./sketch/sketch-styles.mjs";
import { registerSceneDropSetting } from "./scene/scene-drop.mjs";
import { SPLASH_STYLE_SETTING, SPLASH_STYLE_DEFAULT, styleChoices } from "./splash/splash-core.mjs";

const { NumberField, StringField, ObjectField, BooleanField } = foundry.data.fields;

/** Bieżący schemat danych modułu (migracje w migrate.mjs). */
export const SCHEMA_VERSION = 2;

export function registerSettings() {
  // API keys. W6-H: the GM-only world store (key-store.mjs, a private file directory) is the main copy; these client-scope
  // settings are the old per-browser copies, kept and never cleared (key-vault.mjs migrates them, read-only).
  // Client scope on purpose: world-scope settings sync to every player.
  // config: false (W5-F): v14's Configure Settings shows CLIENT settings to players too (`restricted` only matters for
  // world settings), so the keys are edited in the GM-only window of keys-app.mjs (restricted settings menu, password inputs).
  for (const p of PROVIDER_IDS) {
    game.settings.register(MODULE_ID, `apiKey.${p}`, {
      name: `AIIMG.Settings.ApiKey.${p}.Name`,
      hint: "AIIMG.Settings.ApiKey.Hint",
      scope: "client",
      config: false,
      restricted: true,
      type: new StringField({ initial: "", blank: true })
    });
  }

  // Ulepszanie opisów (Claude): osobny klucz Anthropic, też klient (nie synchronizuje się do graczy).
  game.settings.register(MODULE_ID, "apiKey.anthropic", {
    name: "AIIMG.Settings.ApiKey.anthropic.Name",
    hint: "AIIMG.Settings.ApiKey.anthropic.Hint",
    scope: "client",
    config: false,
    restricted: true,
    type: new StringField({ initial: "", blank: true })
  });
  // Runware (runware/runware-core.mjs): cutout, upscale and depth engines; client scope like the other keys.
  game.settings.register(MODULE_ID, "apiKey.runware", {
    name: "AIIMG.Settings.ApiKey.runware.Name",
    hint: "AIIMG.Settings.ApiKey.runware.Hint",
    scope: "client",
    config: false,
    restricted: true,
    type: new StringField({ initial: "", blank: true })
  });
  game.settings.register(MODULE_ID, "enhance.model", {
    name: "AIIMG.Settings.EnhanceModel.Name",
    hint: "AIIMG.Settings.EnhanceModel.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: new StringField({ initial: ENHANCE_DEFAULT_MODEL, blank: true })
  });
  game.settings.register(MODULE_ID, "enhance.effort", {
    name: "AIIMG.Settings.EnhanceEffort.Name",
    hint: "AIIMG.Settings.EnhanceEffort.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: new StringField({
      initial: ENHANCE_DEFAULT_EFFORT,
      blank: true,
      choices: Object.fromEntries(EFFORTS.map((e) => [e, `AIIMG.Settings.EnhanceEffort.${e || "default"}`]))
    })
  });

  const limit = (key, initial) =>
    game.settings.register(MODULE_ID, `limit.${key}`, {
      name: `AIIMG.Settings.Limit.${key}.Name`,
      hint: `AIIMG.Settings.Limit.${key}.HintV2`, // 0 = brak limitu (ostrzeżenie w tekście)
      scope: "world",
      config: true,
      restricted: true,
      type: new NumberField({ initial, min: 0, nullable: false })
    });
  limit("daily", 5);          // USD per day, 0 = unlimited
  limit("monthly", 50);       // USD per month, 0 = unlimited
  limit("perRequest", 1);     // USD, max estimated cost of one request, 0 = unlimited
  limit("batchSize", 50);     // max images in one batch, 0 = unlimited
  registerBuildSettings();    // AI builder harness: model, effort, cache TTL, per-message caps, pre-warm (build/build-settings.mjs)

  // Zmniejszanie/WebP wyników przed zapisem (szczegóły per typ: sekcja „Output” w konfiguracji typu).
  game.settings.register(MODULE_ID, "optimizeImages", {
    name: "AIIMG.Settings.OptimizeImages.Name",
    hint: "AIIMG.Settings.OptimizeImages.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: new BooleanField({ initial: true }),
    onChange: () => syncOptimizerProfile()
  });

  // 2026-12-09: keep the provider's raw picture next to a result made from it (sketch painting, batch scene): save-image.mjs
  // keepRawFiles / saveRawImageEx / dropUsedRaw. Off = the Now raw is never uploaded, a batch raw is emptied once its result is saved.
  game.settings.register(MODULE_ID, "keepRawFiles", {
    name: "AIIMG.Settings.KeepRawFiles.Name",
    hint: "AIIMG.Settings.KeepRawFiles.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: new BooleanField({ initial: true })
  });

  // W6-N: depth parallax on actor sheet portraits (on by default) + the shared image -> depth map index (hidden)
  registerPortraitSetting();
  registerTokenSettings();    // W6-O: depth parallax on canvas tokens
  registerDepthIndexSetting();
  registerSceneDropSetting();   // 2026-12-09: "Scenes tab picture drop: no window" (scene/scene-drop.mjs), before the hub move
  // 2026-12-06: a token picture made by Fast / Batch gets its depth map by itself (free engine only: depth/auto-token.mjs)
  game.settings.register(MODULE_ID, "autoTokenDepth", {
    name: "AIIMG.Settings.AutoTokenDepth.Name",
    hint: "AIIMG.Settings.AutoTokenDepth.Hint",
    scope: "world",
    config: true,
    restricted: true,
    type: new BooleanField({ initial: true })
  });

  // W6-D: stawki i tabela tokenów wyjścia dla SZACUNKÓW pokazywanych w UI (referencje i obraz wyjściowy). Nie zmieniają
  // rozliczenia z usage ani limitów budżetu; to tylko liczby z pomiarów osób trzecich, do nadpisania po własnych testach.
  game.settings.register(MODULE_ID, "est.imageInPrice", {
    name: "AIIMG.Settings.EstInPrice.Name",
    hint: "AIIMG.Settings.EstInPrice.Hint",
    scope: "world", config: true, restricted: true,
    type: new NumberField({ initial: 8, min: 0, nullable: false })
  });
  game.settings.register(MODULE_ID, "est.imageOutPrice", {
    name: "AIIMG.Settings.EstOutPrice.Name",
    hint: "AIIMG.Settings.EstOutPrice.Hint",
    scope: "world", config: true, restricted: true,
    type: new NumberField({ initial: 30, min: 0, nullable: false })
  });
  game.settings.register(MODULE_ID, "est.outputTokens", {
    name: "AIIMG.Settings.EstOutTokens.Name",
    hint: "AIIMG.Settings.EstOutTokens.Hint",
    scope: "world", config: true, restricted: true,
    type: new StringField({ initial: "", blank: true })
  });

  // Hidden state.
  game.settings.register(MODULE_ID, "usage", {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  game.settings.register(MODULE_ID, "imageTypes", {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  // UX phase 2 (decision 4): overrides of the quality tiers of the generate dialog (tiers.mjs), edited in the hub
  game.settings.register(MODULE_ID, TIER_SETTING, {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  // 2026-12-08: "Map from sketch" styles: the GM's texts of the built-in styles + own styles (sketch/sketch-styles.mjs)
  game.settings.register(MODULE_ID, STYLES_SETTING, {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  // 2026-12-14: the style the "new splash" window of a scene tile starts on (splash/splash-core.mjs)
  game.settings.register(MODULE_ID, SPLASH_STYLE_SETTING, {
    name: "AIIMG.Settings.SplashStyle.Name",
    hint: "AIIMG.Settings.SplashStyle.Hint",
    scope: "world", config: true, restricted: true,
    type: new StringField({ required: true, initial: SPLASH_STYLE_DEFAULT, blank: false, choices: styleChoices() })
  });
  // W7-A: last options of the AI Tile window (margin, feather, tokens, mask, versions, shape); GM writes, harmless to read
  game.settings.register(MODULE_ID, "tileOptions", {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  // W8: fade-in nowego / odkrytego AI Tile (sekundy, 0 = bez animacji); czyta tile/tile-fade.mjs
  game.settings.register(MODULE_ID, "tileFadeSeconds", {
    name: "AIIMG.Settings.TileFade.Name",
    hint: "AIIMG.Settings.TileFade.Hint",
    scope: "world", config: true, restricted: true,
    type: new NumberField({ initial: 5, min: 0, max: 30, step: 0.5, nullable: false })
  });
  // Dawna mapa wszystkich batchy: tylko do jednorazowej migracji do slotów `batch.<n>` (migrate.mjs).
  game.settings.register(MODULE_ID, "batches", {
    scope: "world", config: false, type: new ObjectField({ initial: {} })
  });
  game.settings.register(MODULE_ID, "schema", {
    scope: "world", config: false, type: new NumberField({ initial: 0, nullable: false })
  });
  // Jednorazowa kopia ustawień ze starego id "ai-image-gen" (migrate-id.mjs): flaga per przeglądarka GM-a i per świat.
  game.settings.register(MODULE_ID, MIGRATED_CLIENT, {
    scope: "client", config: false, type: new BooleanField({ initial: false })
  });
  // W6-H: per browser: its client keys were copied to the world store (read back OK) / providers that follow the store
  game.settings.register(MODULE_ID, MIGRATED_FLAG, {
    scope: "client", config: false, type: new BooleanField({ initial: false })
  });
  game.settings.register(MODULE_ID, FOLLOW_STORE, {
    scope: "client", config: false, type: new ObjectField({ initial: {} })
  });
  game.settings.register(MODULE_ID, MIGRATED_WORLD, {
    scope: "world", config: false, type: new BooleanField({ initial: false })
  });
  // Jeden rekord batcha na ustawienie: zapis jednego nie nadpisuje innych. onChange odpala się na
  // każdym kliencie, więc UI (okno batchy, przypomnienie o wyborze) odświeża się też u drugiego GM-a.
  for (let i = 0; i < SLOTS; i++) {
    game.settings.register(MODULE_ID, slotKey(i), {
      scope: "world", config: false, type: new ObjectField({ initial: {} }),
      onChange: (v) => Hooks.callAll("aiImageGen.batchUpdate", v?.id ? v : { id: null, removed: true })
    });
  }
  moveSettingsToHub();
}

/**
 * UX phase 2 (F21): world settings shown in Foundry's list move to the hub (hub-app.mjs: Budżet / Zaawansowane), so the
 * list keeps only the hub button. Only the `config` flag changes: keys, scopes, types and stored values stay as they
 * are (no migration). Client settings a player may need ("no parallax extras on this device") stay in Foundry's list.
 */
export const HUB_SETTINGS = [];
function moveSettingsToHub() {
  HUB_SETTINGS.length = 0;
  for (const [id, cfg] of game.settings.settings) {
    if (cfg.namespace !== MODULE_ID || !cfg.config || cfg.scope === "client") continue;
    cfg.config = false;
    HUB_SETTINGS.push(cfg.key);
  }
}

// W6-B: invisible characters of a pasted key (NBSP, zero-width, BOM, newline...) are stripped on every read, so a key
// saved before the keys window normalised it still works. A visible non-ASCII character stays: the request paths refuse
// it with a clear message (key-check.mjs) instead of letting fetch() throw.
// W6-H: the value comes from key-vault.mjs (world store in memory, else this browser's client copy); "" for a non-GM.
export const getKey = (provider) => normalizeApiKey(vaultKey(provider));
export const getLimit = (key) => game.settings.get(MODULE_ID, `limit.${key}`);
