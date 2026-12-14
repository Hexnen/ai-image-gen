import { MODULE_ID, OLD_MODULE_ID } from "./constants.mjs";
import { registerSettings, getKey } from "./settings.mjs";
import * as limits from "./limits.mjs";
import * as providers from "./providers/index.mjs";
import * as imageTypes from "./image-types.mjs";
import * as configStore from "./config-store.mjs";
import * as batch from "./batch/index.mjs";
import { ImageConfigApp } from "./config-app.mjs";
import { registerKeysMenu, openKeys } from "./keys-app.mjs";
import { BatchesApp } from "./batch-app.mjs";
import { LogApp } from "./log-app.mjs";
import * as callLog from "./call-log.mjs";
import { initCostLearning } from "./cost-learning.mjs";
import { GenerateDialog } from "./generate-dialog.mjs";
import { registerSheetButtons } from "./sheet-button.mjs";
import { registerContextMenus } from "./context-menu.mjs";
import { openPickForBatch } from "./pick-app.mjs";
import { runMigrations, migrateTokenHints } from "./migrate.mjs";
import { migrateFromAiImageGen } from "./migrate-id.mjs";
import { initVault, listenVault } from "./key-vault.mjs";
import { syncOptimizerProfile } from "./optimize.mjs";
import { generateImage, estimateGeneration, submitImageBatch } from "./api.mjs";
import { registerBatchApply, registerBatchUi } from "./batch/external.mjs";
import { startBatchNotify } from "./batch-notify.mjs";
import * as jobsRegistry from "./workshop/registry.mjs";
import { TILE_TYPE_KEY, DEFAULT_TILE_PROMPT, isLegacyTilePrompt } from "./tile/tile-core.mjs";
import { installTileFade, fadeState } from "./tile/tile-fade.mjs";
import { installTileLayer } from "./tile/tile-layer.mjs";
import { UPSCALE_TYPE_KEY, UPSCALE_APPLY_ID, MAP_UPSCALE_PROMPT, MAP_UPSCALE_OPTS, MAP_GENERATE_PROMPT, MAP_DEPTH_DEFAULTS, TOTM_TYPE_KEY, SCENE_GENERATE_PROMPT, SCENE_UPSCALE_PROMPT, LEGACY_MAP_GENERATE_PROMPTS, LEGACY_SCENE_GENERATE_PROMPTS } from "./upscale/upscale-core.mjs";
import { registerSceneButtons } from "./scene/scene-buttons.mjs";
import { registerSceneDrop } from "./scene/scene-drop.mjs";
import { registerSceneTiles } from "./scene/scene-tile.mjs";
import { registerTheatre } from "./scene/theatre.mjs";
import { registerSplashEntry, registerSplashJobs, splashApi } from "./splash/splash.mjs";
import { registerSketch } from "./sketch/sketch-entry.mjs";
import { registerSceneGen } from "./scene/scene-gen-entry.mjs";
import { registerNowPicks } from "./batch/now-entry.mjs";
import { SCENE_TYPE_MODEL } from "./scene/scene-gen-plan.mjs";
import { registerVariants } from "./variant/variant-entry.mjs";
import { registerFlatten } from "./flatten/flatten-entry.mjs";
import { registerMapHistory, attachHistoryApi } from "./maphistory/map-history-entry.mjs";
import { buildUiApi } from "./ui-kit/index.mjs";
import { liveWallet } from "./ui-kit/live.mjs";
import { registerRecipeSetting, buildReadinessApi } from "./readiness/index.mjs";
import { registerPipeline, registerSceneDefault } from "./pipeline/entry.mjs";
import { syncLib, page as syncPage, role as syncRole } from "./sync/lib.mjs";
import { mountWorldStores } from "./sync/world-store.mjs";
import { IMG_LIB_VERSION } from "./img/img-lib.mjs";

/**
 * The old module (id "ai-image-gen") is enabled at the same time: this one stays dormant (no API, no poller, no buttons,
 * no settings copy) so the same batch is never ingested twice and the copy is not taken from values that still change.
 * Evaluated lazily: game.modules is ready from `init` on.
 */
/**
 * This code runs, but not as "moinens-ai-gen": the server still has the package registered under the OLD id (it was
 * started before the rename and the folder was renamed or the manifest changed under it). Then the "old module" that is
 * active IS this module, so the both-active warning would tell the GM to disable the only copy. Stay idle with an
 * accurate message instead (template paths use modules/moinens-ai-gen, which the server does not serve yet).
 */
export const runningUnderOldId = () => !game.modules.get(MODULE_ID)?.active;
const oldModuleActive = () => !runningUnderOldId() && !!game.modules.get(OLD_MODULE_ID)?.active;
const dormant = () => runningUnderOldId() || oldModuleActive();

Hooks.once("init", () => {
  if (runningUnderOldId()) return;   // nothing under the new namespace until the server knows the new id
  // stage 5 (sync-primitives.md §14): the moinen-sync library (page election, roles, bus, leases) is built here, once
  try { syncLib(); } catch (e) { console.error(`${MODULE_ID} | moinen-sync`, e); }
  registerSettings();   // always: the settings must exist for the later copy and for the config window
  registerKeysMenu();   // GM-only window for the API keys (they are config:false: client settings would show to players)
  registerRecipeSetting(); // UX phase 4 (I-4): recipes (world setting, no secrets)
  // cleanup AIG-4: imageTypes / tiers / recipes / depthIndex are written by ONE page (moinen-sync S6); the rpc handlers on every client
  try { mountWorldStores(); } catch (e) { console.error(`${MODULE_ID} | world stores`, e); }
  if (oldModuleActive()) return;
  registerSheetButtons();
  registerSceneDefault(); // D4: a new scene's token parallax follows the world setting
  registerContextMenus();
  installTileFade();   // W8: AI Tile fade-in on every client (create by this GM / reveal to players)
  installTileLayer();  // W10: AI Tile mesh under the scene's map overlays (darkness/zones/wet ground apply to it)
  registerSceneButtons();   // 2026-12-04: Scenes tab footer (GM): generate scene, upscale, depth, AI Tile (scene/scene-buttons.mjs)
  registerSceneDrop();      // 2026-12-09: a picture dropped on the Scenes tab -> a new scene (scene/scene-drop.mjs)
  registerSceneTiles();     // 2026-12-14: Scenes tab tiles (GM): click = view, Activate, cog, inline map variants (scene/scene-tile.mjs)
  registerTheatre();        // 2026-12-14: a scene's theatre pictures (its "totm" levels), every client (scene/theatre.mjs)
  registerSplashEntry();    // 2026-12-14: a scene's splash picture shown on entry, through Sketch Reveal, every client (splash/splash.mjs)
  registerFlatten();        // 2026-12-08: flattened tiles hidden on every client + api.flatten (flatten/flatten-entry.mjs)
  registerMapHistory();     // 2026-12-08: the map's version history + AI tile history, recorded on the GM page (maphistory/)
});

Hooks.once("ready", async () => {
  if (runningUnderOldId()) {
    if (game.user.isGM) ui.notifications.warn(game.i18n.localize("AIIMG.Rename.StaleServer"), { permanent: true });
    console.warn(`${MODULE_ID} | loaded under the old id "${OLD_MODULE_ID}" (the server has not picked up the rename yet): idle until Foundry is restarted`);
    return;
  }
  if (oldModuleActive()) {
    if (game.user.isGM) ui.notifications.warn(game.i18n.localize("AIIMG.Rename.BothActive"), { permanent: true });
    console.warn(`${MODULE_ID} | "${OLD_MODULE_ID}" is still active: this module stays idle until it is disabled`);
    return;
  }
  // Every client: only what is needed to register image types (harmless; the registry lives in memory).
  const api = {
    apiVersion: 5, // 5: api.imgLib + api.parallaxLib v2 (2026-12-02, map-parallax dedup: img/img-lib.mjs, parallax/parallax-lib.mjs); 4: api.parallaxLib (2026-12-02, parallax/parallax-lib.mjs); 2: api.ui (UX phase 3 gen kit, scripts/ui-kit/index.mjs; api.ui.version); 3: api.readiness + api.recipes + openReadiness (GM); + api.plans (phase 4.2)
    // UX phase 3 (I-13/I-6): the shared gen kit on every client; wallet(order) = the money meter's live numbers, GM only
    // (R-13: a player gets the builders but no spend/limit figures through the API)
    ui: buildUiApi(game.user?.isGM ? { wallet: (order, overrides) => liveWallet(order, overrides) } : {}),
    registerImageType: imageTypes.registerImageType,
    unregisterImageType: imageTypes.unregisterImageType,
    // 2026-12-02: ai-gen's pure image code (PNG, worker client, D230 depth rounding) as a versioned library for other modules
    // (Map Parallax); `url` is for module workers, which cannot reach the api. Every client.
    imgLib: { version: IMG_LIB_VERSION, url: new URL("./img/img-lib.mjs", import.meta.url).href, load: () => import("./img/img-lib.mjs") },
    // stage 5: which page of this user does the jobs (batch poll / ingest) and writes the world migrations (diagnostics)
    syncStatus: () => ({ page: syncPage.id, acting: syncPage.actingNow(), stale: syncPage.stale(), jobs: syncRole.mineNow("jobs"), activeGM: syncRole.mineNow("activeGM") })
  };
  // Everything else (settings access, estimates, generation, log, batch engine) is GM-only: a player gets none of it.
  if (game.user.isGM) {
    Object.assign(api, {
      providers, limits, getKey, imageTypes, configStore,
      openConfig: () => ImageConfigApp.open(),
      openKeys,
      openBatches: () => BatchesApp.open(),
      openLog: () => LogApp.open(),
      // moinen-assets (downloads audit, step 2): ToonOut and later models through the shared loader; GM only
      assets: {
        open: () => import("./shared/assets/index.mjs").then((m) => m.openAssetsWindow()),
        handle: () => import("./shared/assets/index.mjs").then((m) => m.assets(MODULE_ID)),
        stats: () => import("./shared/assets/index.mjs").then((m) => m.assetStats())
      },
      // UX phase 3 (I-1): Pracownia + the job registry (other modules list their own work: api.jobs.register)
      openPracownia: (o) => import("./workshop/pracownia-app.mjs").then((m) => m.PracowniaApp.open(o)),
      jobs: {
        register: jobsRegistry.registerJobSource,
        changed: jobsRegistry.jobsChanged,
        list: () => import("./workshop/pracownia-app.mjs").then((m) => m.PracowniaApp.collectRows())
      },
      generate: (document) => GenerateDialog.open(document),
      // 2026-12-15: a scene's splash pictures without the window (splash/splash.mjs splashApi)
      splash: splashApi,
      // UX phase 4 (I-3/I-4): readiness registry (other modules register their asset columns), recipes, the board
      ...buildReadinessApi(),
      openPick: (batchId) => openPickForBatch(batchId),
      listImageTypes: () => imageTypes.detectImageTypes(),
      estimateGeneration,
      generateImage,
      // batch for other modules: results are saved and handed to the handler registered under `apply`
      submitImageBatch,
      registerBatchApply,
      // TH #6: optional describe/open callbacks for a module's batch items (batches window + notifications)
      registerBatchUi,
      // W6-K: re-download + save paid batch results whose save failed (read-only at the provider, no new generation)
      retryBatchSave: (batchId, opts) => batch.retryBatchSave(batchId, opts),
      batch, callLog
    });
  }
  // Settings copied from the old id first (keys, limits, types, batch slots), then the schema migrations on the new namespace.
  if (game.user.isGM) await migrateFromAiImageGen();
  // bugfix H-06: batch records keep no descriptions / prompts (a world setting reaches the players); this browser keeps them
  if (game.user.isGM) await batch.migrateBatchSecrets().catch((e) => console.warn(`${MODULE_ID} | batch secrets migration`, e));
  // W6-H: API keys from the GM-only world store into memory + one-time copy of this browser's client keys (never cleared)
  if (game.user.isGM) { listenVault(); await initVault(); }
  // W7-A AI Tile: its own image type (provider, model, size limit, prompt template, output) in the config window
  try {
    imageTypes.registerImageType({
      key: TILE_TYPE_KEY, label: "AIIMG.Tile.TypeLabel", group: "AIIMG.Tile.Group", owner: MODULE_ID,
      defaults: { promptTemplate: DEFAULT_TILE_PROMPT, width: 2048, height: 2048, quality: "medium",
        refPurpose: "max", refMaxEdge: 512, // only the type's own references; the sent map picture is never shrunk
        output: { maxEdge: 4096, format: "webp", quality: 0.9 } }
    });
  } catch (e) { console.error(`${MODULE_ID} | AI Tile type`, e); }
  // 2026-12-09: a saved vehicle / challenge token type still holding the old "head and shoulders" hint gets its type's hint
  if (game.user.isGM) {
    migrateTokenHints(configStore.patchSavedConfig)
      .then((keys) => keys.length && console.info(`${MODULE_ID} | token prompt hint fitted to the actor type:`, keys))
      .catch((e) => console.warn(`${MODULE_ID} | token prompt hint migration`, e));
  }
  // W7-B: a saved AI Tile prompt equal to an earlier default (two images) becomes the current default; own templates stay
  if (game.user.isGM) {
    configStore.patchSavedConfig(TILE_TYPE_KEY, (s) => (isLegacyTilePrompt(s.promptTemplate) ? { promptTemplate: DEFAULT_TILE_PROMPT } : null))
      .then((done) => done && console.info(`${MODULE_ID} | AI Tile: old default prompt template replaced by the new default`))
      .catch((e) => console.warn(`${MODULE_ID} | AI Tile prompt migration`, e));
  }
  // 2026-11-29 upscale (any image; settings in each type's Upscale tab): the scene map's own type + the batch handler (results arrive at any later start, so register every time)
  if (game.user.isGM) {
    try {
      // 2026-12-04: the Image tab generates whole maps ("Generuj scenę", scene/scene-gen.mjs); the upscale has its own prompt.
      // 2026-12-08: two scene types, one per scene mode (scene/scene-mode.mjs): "Scene map" (top-down) and "Theatre of the
      // mind" (eye level); the same settings, their own generation and upscale prompts
      // 2026-12-09: both generate with Nano Banana 3 until the GM saves another model (scene-gen-plan.mjs SCENE_TYPE_MODEL; a
      // saved type keeps its own); the upscale keeps the module's earlier default (OpenAI) instead of following the Image tab
      const sceneDefaults = (promptTemplate, prompt) => ({ ...SCENE_TYPE_MODEL, promptTemplate, width: 2048, height: 2048, quality: "high",
        refPurpose: "max", refMaxEdge: 768, output: { maxEdge: 4096, format: "webp", quality: 0.92 },
        upscale: { ...MAP_UPSCALE_OPTS, prompt, provider: "openai", model: providers.defaultModelId("openai") },
        // 2026-12-06: scene-map depth at 770 px (an untouched pre-v5 save at 518 moves too: depth-settings.mjs v5)
        depth: { ...MAP_DEPTH_DEFAULTS } });
      imageTypes.registerImageType({
        key: UPSCALE_TYPE_KEY, label: "AIIMG.Upscale.TypeLabel", group: "AIIMG.Upscale.Group", owner: MODULE_ID,
        defaults: sceneDefaults(MAP_GENERATE_PROMPT, MAP_UPSCALE_PROMPT)
      });
      imageTypes.registerImageType({
        key: TOTM_TYPE_KEY, label: "AIIMG.Upscale.TypeLabelTotm", group: "AIIMG.Upscale.Group", owner: MODULE_ID,
        defaults: sceneDefaults(SCENE_GENERATE_PROMPT, SCENE_UPSCALE_PROMPT)
      });
      registerBatchApply(UPSCALE_APPLY_ID, (a) => import("./upscale/upscale-flow.mjs").then((m) => m.applyUpscaleBatchItem(a)), {
        describe: (item) => {
          const p = item?.meta?.payload ?? {};
          let name = "?";
          try { name = fromUuidSync(p.uuid)?.name ?? "?"; } catch { /* deleted document */ }
          return { name: `${name} #${(Number(p.idx) || 0) + 1}`, kind: game.i18n.localize("AIIMG.Upscale.Title") };
        }
      });
    } catch (e) { console.error(`${MODULE_ID} | upscale type`, e); }
    // 2026-12-04: a saved Scene map type whose Image-tab prompt is still the old default (the upscale's text, unused by the
    // upscale itself) gets the map-generation default; an own prompt stays
    // 2026-12-09: so does one still holding an earlier generation default (strict camera, look words apart), both scene types
    for (const [key, now, old] of [[UPSCALE_TYPE_KEY, MAP_GENERATE_PROMPT, [MAP_UPSCALE_PROMPT, ...LEGACY_MAP_GENERATE_PROMPTS]], [TOTM_TYPE_KEY, SCENE_GENERATE_PROMPT, LEGACY_SCENE_GENERATE_PROMPTS]]) {
      configStore.patchSavedConfig(key, (s) => (old.includes(s.promptTemplate) ? { promptTemplate: now } : null))
        .then((done) => done && console.info(`${MODULE_ID} | ${key}: the Image tab's prompt is now the current generation default`))
        .catch((e) => console.warn(`${MODULE_ID} | ${key} prompt migration`, e));
    }
    api.upscale = {
      open: (o) => import("./upscale/upscale-app.mjs").then((m) => m.UpscaleApp.open(o)),
      // prepare(doc, {field, levelId, opts, mode}): plan + cost of an upscale, nothing sent
      prepare: (doc, o = {}) => import("./upscale/upscale-flow.mjs").then((m) => m.prepareUpscale(m.targetFor(doc, o), o)),
      typeKey: UPSCALE_TYPE_KEY
    };
  }
  if (game.user.isGM) {
    api.tile = {
      start: (o) => import("./tile/tile-app.mjs").then((m) => m.startAiTile(o)),
      prepare: (o) => import("./tile/tile-flow.mjs").then((m) => m.prepareJob(o)),
      typeKey: TILE_TYPE_KEY,
      // cleanup AIG-14: console / live-test handles (were bare exports nobody imported). The draw tool is loaded on demand,
      // as before: asking about it loads the module (nothing is drawing then)
      debug: {
        fadeState,
        isDrawing: () => import("./tile/tile-draw.mjs").then((m) => m.isDrawing()),
        cancelDrawing: () => import("./tile/tile-draw.mjs").then((m) => m.cancelDrawing()),
        activeTool: () => import("./tile/tile-draw.mjs").then((m) => m._activeTool())
      }
    };
  }
  registerSketch(api);   // 2026-12-08 "Map from sketch": its image type + api.sketch (GM; sketch/sketch-entry.mjs)
  registerSceneGen();      // 2026-12-09 "Generuj scenę" through the Batch API: its batch handler (GM; scene/scene-gen-entry.mjs)
  registerSplashJobs();    // 2026-12-14 splash pictures: image type + batch handler (GM; splash/splash.mjs)
  registerNowPicks();      // paid "Now" pictures that waited on disk: what "Use" does for them (GM; batch/now-entry.mjs)
  registerVariants(api);   // 2026-12-08 map variants: one image type per variant + api.variants (GM; variant/variant-entry.mjs)
  attachHistoryApi(api);   // 2026-12-08 map history: api.history (jump, sketch versions, AI tiles; GM; maphistory/map-history-entry.mjs)
  // 2026-11-30 character pipeline: api.characterFlow / api.pipeline, Pracownia rows, B3 listener (GM)
  registerPipeline(api);
  game.modules.get(MODULE_ID).api = api;
  // moinen-assets: list this module's assets.json in the shared "Zasoby" window (GM only; players and the tablet load nothing)
  if (game.user.isGM) import("./shared/assets/index.mjs").then((m) => m.assets(MODULE_ID)).catch((e) => console.error(`${MODULE_ID} | moinen-assets`, e));
  // AI builder pack registry (spec 3.3): GM only, loaded dynamically; it imports a system pack only for the matching system, and a failure never touches image generation.
  if (game.user.isGM) import("./build/registry.mjs").then((m) => m.startBuildRegistry(api)).catch((e) => console.error(`${MODULE_ID} | AI builder registry failed to load`, e));
  if (game.user.isGM) import("./build/builder-api.mjs").then((m) => m.attachBuilder(api)).catch((e) => console.error(`${MODULE_ID} | AI builder harness failed to load`, e));
  // AI builder drawer (T7): header button on supported actor sheets + the docked drawer; GM only, idle until the pack is ready
  if (game.user.isGM) import("./build/drawer-app.mjs").then((m) => m.startDrawer(api)).catch((e) => console.error(`${MODULE_ID} | AI builder drawer failed to load`, e));
  // hook name kept from the old id: modules that started earlier can now register their types. api.build is NOT there yet
  // (the three imports above attach it later): wait for "moinensAiGen.harnessReady" / "moinensAiGen.packReady" for it.
  Hooks.callAll("aiImageGen.ready", api);
  // local-media-optimizer (jeśli jest): profil folderu danych ai-image-gen/ (DATA_ROOT) z naszymi domyślnymi limitami.
  syncOptimizerProfile();
  if (game.user.isGM) {
    try { await runMigrations(); }
    catch (e) { console.error(`${MODULE_ID} | migration failed (will retry next start)`, e); }
    callLog.initLog();
    initCostLearning(); // estimates learn from real costs in the log
    batch.startPoller();
    // N5: finished batches settle their call-log rows (result row for every item, submit rows leave "pending")
    batch.startSettler();
    // F4/F25/I-2: one digest at load and on return, one toast per wave of changes, a count badge on the toolbar
    startBatchNotify();
    // UX phase 4 part 2 (I-5): the Gotowość plans go on after a reload (their children are sent when parents land)
    import("./readiness/plan-engine.mjs").then((m) => m.startPlanEngine()).catch((e) => console.error(`${MODULE_ID} | plan engine`, e));
    // D8: the adapter's limits, so the Depth tab offers only the mask models this card can run (no download, no model)
    Promise.all([import("./depth/gpu-caps.mjs"), import("./depth/engine.mjs")]).then(([c, e]) => c.refreshGpuCaps(e.probeWebGPU)).catch((e) => console.warn(`${MODULE_ID} | gpu caps`, e));
  }
  console.log(`${MODULE_ID} | ready`);
});

// Left-hand toolbar buttons (GM only). v14: controls is a record keyed by control name.
Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM || dormant()) return;
  // Own control category (no canvas layer): the three buttons live here, not under Token Controls.
  const group = controls[MODULE_ID] = {
    name: MODULE_ID,
    order: Object.keys(controls).length,
    title: "AIIMG.Controls.Category",
    icon: "fa-solid fa-wand-magic-sparkles",
    visible: true,
    tools: {}
  };
  const add = (id, title, icon, open) => {
    group.tools[`${MODULE_ID}-${id}`] = {
      name: `${MODULE_ID}-${id}`,
      title,
      icon,
      order: Object.keys(group.tools).length,
      button: true,
      visible: true,
      onChange: open
    };
  };
  // UX phase 2 (F21/F5): the hub (keys, budget, image types, advanced) first; the type editor stays one click away
  add("hub", "AIIMG.Controls.Hub", "fa-solid fa-gear", () => import("./hub-app.mjs").then((m) => m.HubApp.open()));
  add("config", "AIIMG.Controls.Open", "fa-solid fa-wand-magic-sparkles", () => ImageConfigApp.open());
  // UX phase 3 (I-1/I-14): ONE entry for all generation work (Batches and Log live inside it and on the API)
  add("pracownia", "AIIMG.Controls.Pracownia", "fa-solid fa-swatchbook", () => import("./workshop/pracownia-app.mjs").then((m) => m.PracowniaApp.open()));
  // UX phase 4 (I-3): the cast's readiness board
  add("readiness", "AIIMG.Controls.Readiness", "fa-solid fa-table-cells", () => import("./readiness/board-app.mjs").then((m) => m.ReadinessApp.open()));
  // W7-A: draw a shape on the map, the model changes it, the result is pasted as a Tile
  add("tile", "AIIMG.Controls.Tile", "fa-solid fa-vector-square", () => import("./tile/tile-app.mjs").then((m) => m.startAiTile()).catch((e) => console.error(`${MODULE_ID} | AI Tile`, e)));
  // 2026-11-29: upscale the scene's map (tiles -> model -> stitched bigger file)
  add("upscale", "AIIMG.Controls.Upscale", "fa-solid fa-up-right-and-down-left-from-center", () => import("./upscale/upscale-app.mjs").then((m) => m.UpscaleApp.open()).catch((e) => console.error(`${MODULE_ID} | map upscale`, e)));
  // 2026-12-08: bake the viewed level's floor tiles into its map picture (reversible)
  add("flatten", "AIIMG.Controls.Flatten", "fa-solid fa-layer-group", () => import("./flatten/flatten-app.mjs").then((m) => m.openFlatten()).catch((e) => console.error(`${MODULE_ID} | flatten`, e)));
  // 2026-12-08: night / winter / another style… of the viewed level's map, same framing (variant/)
  add("variants", "AIIMG.Controls.Variants", "fa-solid fa-cloud-moon", () => import("./variant/variant-app.mjs").then((m) => m.VariantApp.open()).catch((e) => console.error(`${MODULE_ID} | map variants`, e)));
});
