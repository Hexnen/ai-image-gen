// Live check helpers for thick tokens (page side; eval in a GM seat: `rc.mjs eval gm @dev/thick-tokens-live.js`, then
// `return await TT.setup()` etc.). Test world only (lane). Everything it creates is recorded in sessionStorage and removed
// by TT.cleanup(). Fixtures: Data/_tests/thick-tokens/ (piotr = has a depth map, rudy = none; *-framed = Tokenizer layout).
(() => {
  const AI = "moinens-ai-gen", MP = "moinens-map-parallax", DIR = "_tests/thick-tokens";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const coins = () => game.modules.get(AI).api?.parallax?.tokens?.coins;
  const tokApi = () => game.modules.get(AI).api?.parallax?.tokens;
  const mapApi = () => game.modules.get(MP)?.api;
  const store = {
    get: () => { try { return JSON.parse(sessionStorage.getItem("TT") ?? "{}"); } catch { return {}; } },
    set: (o) => sessionStorage.setItem("TT", JSON.stringify(o))
  };
  const FIX = [
    { name: "TT piotr framed (depth)", src: `${DIR}/piotr-framed.webp`, framed: true },
    { name: "TT rudy framed", src: `${DIR}/rudy-framed.webp` },
    { name: "TT piotr square (depth)", src: `${DIR}/piotr.webp` },
    { name: "TT rudy square", src: `${DIR}/rudy-square.webp` }
  ];
  const FLAG = {
    v: 1, src: `${DIR}/piotr-framed.webp`, image: `${DIR}/piotr.webp`, frame: "modules/vtta-tokenizer/img/default-frame-pc.png",
    map: { ax: 1.2121212121212122, bx: -0.10606060606060606, ay: 1.2121212121212122, by: -0.10606060606060606 },
    fmap: { ax: 1, bx: 0, ay: 1, by: 0 }
  };

  async function waitCanvas(id) {
    for (let i = 0; i < 60 && !(canvas.ready && (!id || canvas.scene?.id === id)); i++) await sleep(500);
    return canvas.ready;
  }

  window.TT = {
    scenes: () => game.scenes.contents.map((s) => ({ id: s.id, name: s.name, map: !!s.flags?.[MP], depth: s.flags?.[MP]?.depth ?? null, bg: s.background?.src ?? null })),

    /** Make the fixture tokens in a row around (cx, cy) of `sceneId` (viewed), plus `extra` copies on a grid for perf. */
    async setup({ sceneId, cx, cy, extra = 0, spacing = 2 } = {}) {
      const scene = game.scenes.get(sceneId);
      if (!scene) throw new Error("no scene");
      const st = store.get();
      st.sceneId = sceneId;
      st.sceneFlag ??= scene.getFlag(AI, "tokenParallax") ?? null;
      st.ids ??= [];
      store.set(st);
      if (canvas.scene?.id !== sceneId) { await scene.view(); await waitCanvas(sceneId); }
      await scene.setFlag(AI, "tokenParallax", true);
      const g = canvas.grid.size;
      cx ??= canvas.dimensions.sceneRect.x + canvas.dimensions.sceneRect.width / 2;
      cy ??= canvas.dimensions.sceneRect.y + canvas.dimensions.sceneRect.height / 2;
      const data = FIX.map((f, i) => ({
        name: f.name, x: Math.round(cx + (i - 1.5) * spacing * g - g / 2), y: Math.round(cy - g / 2), width: 1, height: 1,
        texture: { src: f.src }, flags: f.framed ? { [AI]: { tokenFrame: FLAG } } : {}
      }));
      const cols = Math.ceil(Math.sqrt(extra || 1));
      for (let i = 0; i < extra; i++) {
        const f = FIX[i % 4], r = Math.floor(i / cols), c = i % cols;
        data.push({ name: `TT extra ${i}`, x: Math.round(cx + (c - cols / 2) * g * 1.15), y: Math.round(cy + (r + 1.5) * g * 1.15), width: 1, height: 1,
          texture: { src: f.src }, flags: f.framed ? { [AI]: { tokenFrame: FLAG } } : {} });
      }
      const made = await scene.createEmbeddedDocuments("Token", data);
      st.ids.push(...made.map((d) => d.id));
      store.set(st);
      await sleep(1500);
      return { made: made.length, ids: made.map((d) => d.id), coins: coins()?.status() };
    },

    /** Remove the extra perf tokens only (keep the 4 fixtures). */
    async dropExtras() {
      const ids = canvas.scene.tokens.filter((t) => t.name.startsWith("TT extra")).map((t) => t.id);
      if (ids.length) await canvas.scene.deleteEmbeddedDocuments("Token", ids);
      const st = store.get(); st.ids = (st.ids ?? []).filter((i) => !ids.includes(i)); store.set(st);
      return ids.length;
    },

    async cleanup() {
      const st = store.get();
      const scene = game.scenes.get(st.sceneId);
      if (scene) {
        const ids = (st.ids ?? []).filter((i) => scene.tokens.has(i));
        if (ids.length) await scene.deleteEmbeddedDocuments("Token", ids);
        if (st.sceneFlag === null || st.sceneFlag === undefined) await scene.unsetFlag(AI, "tokenParallax");
        else await scene.setFlag(AI, "tokenParallax", st.sceneFlag);
      }
      sessionStorage.removeItem("TT");
      return { removed: st.ids?.length ?? 0 };
    },

    status: () => ({ coins: coins()?.status(), map: mapApi()?.status?.(), tokens: tokApi()?.status?.().views?.map((v) => ({ src: v.src, status: v.status, enabled: v.enabled })) }),

    /** Pan the camera smoothly (screen-space path of the view centre in scene px), `ms` per leg. */
    async pan(points, ms = 2500, scale = null) {
      for (const p of points) await canvas.animatePan({ x: p.x, y: p.y, scale: p.scale ?? scale ?? canvas.stage.scale.x, duration: ms });
      return true;
    },

    /**
     * Cost: `frames` frames with coins drawn, `frames` frames held (no coins), alternating blocks of 30; per frame the whole
     * render CPU (renderer.render wrapped), the coin CPU (coinApi) and the coin GPU (timer query around each coin layer).
     */
    async perf(frames = 300) {
      const r = canvas.app.renderer, gl = r.gl, ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
      const pending = [], gpu = { on: [], off: [] }, cpu = { on: [], off: [] }, coinCpu = [];
      let mode = "on";
      const baseRender = r.render;
      r.render = function (...a) { const t0 = performance.now(); const out = baseRender.apply(this, a); cpu[mode].push(performance.now() - t0); return out; };
      const wrapped = new WeakSet();
      const wrapLayers = () => {
        for (const l of canvas.primary.children) {
          if (!l.name?.startsWith("aiimg-coins") || wrapped.has(l)) continue;
          wrapped.add(l);
          const base = l.render.bind(l);
          l.render = (rr) => {
            if (!ext || mode !== "on") return base(rr);
            rr.batch.flush();
            const q = gl.createQuery();
            gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
            base(rr);
            rr.batch.flush();
            gl.endQuery(ext.TIME_ELAPSED_EXT);
            pending.push(q);
          };
        }
      };
      const collect = () => {
        while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
          const q = pending.shift();
          if (!gl.getParameter(ext.GPU_DISJOINT_EXT)) gpu.on.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
          gl.deleteQuery(q);
        }
      };
      const nextFrame = () => new Promise((res) => requestAnimationFrame(() => res()));
      coins().resetStats();
      for (let i = 0; i < frames * 2; i++) {
        mode = Math.floor(i / 30) % 2 === 0 ? "on" : "off";
        coins().setHold(mode === "off");
        wrapLayers();
        const before = coins().status().cpuMeanMs;
        await nextFrame();
        collect();
        if (mode === "on") coinCpu.push(coins().status().cpuLastMs);
      }
      coins().setHold(false);
      r.render = baseRender;
      for (let i = 0; i < 20 && pending.length; i++) { await nextFrame(); collect(); }
      const cpuMean = coins().status().cpuMeanMs;
      const q = (a) => { const s = [...a].sort((x, y) => x - y); const p = (k) => s.length ? s[Math.min(s.length - 1, Math.floor(k * s.length))] : null; return { n: s.length, med: p(0.5), p95: p(0.95), max: s.at(-1) ?? null }; };
      return { coins: coins().status().coinsLastFrame, layers: coins().status().layers, gpuCoins: q(gpu.on), renderCpuOn: q(cpu.on), renderCpuOff: q(cpu.off), coinCpu: q(coinCpu), coinCpuMean: cpuMean, timer: !!ext };
    }
  };
  return Object.keys(window.TT);
})();
