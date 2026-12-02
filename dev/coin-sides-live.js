// Live check helpers for the thick tokens' side colour and shape (2026-12-02). Page side, GM seat, TEST WORLD ONLY (a lane).
// Paste into the console (or eval it), then:
//   await CS.setup()                 -> scene "TEST coin sides" with a row of shapes and a row of colour modes (made or reused)
//   await CS.sheet(name, items)      -> renders each token at a tilt, saves one labelled PNG to Data/_tests/coin-sides/<name>
//   await CS.band(token, name)       -> saves the edge band the "primary" colour is read from, with the colours it gave
// The camera tilt is forced through coins.setOverride (reset with coins.setOverride(null)). Delete the scene after the check.
(() => {
  const AI = "moinens-ai-gen", DIR = "_tests/coin-sides";
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const coins = () => game.modules.get(AI).api.parallax.tokens.coins;
  const FP = () => foundry.applications.apps.FilePicker.implementation;
  async function save(cv, name) {
    const blob = await new Promise((res) => cv.toBlob(res, "image/png"));
    const r = await FP().upload("data", DIR, new File([blob], name, { type: "image/png" }), {}, { notify: false });
    return r?.path ?? r;
  }
  window.CS = {
    async setup({ img = "modules/invincible-core/assets/tokens/atom-eve.webp", img2 = "modules/invincible-core/assets/tokens/battle-beast2.webp" } = {}) {
      let sc = game.scenes.getName("TEST coin sides");
      if (!sc) sc = await Scene.create({ name: "TEST coin sides", width: 2400, height: 1600, padding: 0, grid: { size: 100 }, backgroundColor: "#3a3f45", tokenVision: false });
      if (canvas.scene?.id !== sc.id) await sc.view();
      for (let i = 0; i < 60 && !(canvas.ready && canvas.scene?.id === sc.id); i++) await sleep(500);
      await sc.deleteEmbeddedDocuments("Token", sc.tokens.map((t) => t.id));
      const data = [];
      ["straight", "rounded", "bevel", "rim"].forEach((s, i) => data.push({ name: `shape ${s}`, x: 200 + i * 550, y: 250, width: 3, height: 3, texture: { src: img }, flags: { [AI]: { coinSideShape: s } } }));
      ["edge", "primary", "custom", "average"].forEach((c, i) => data.push({ name: `color ${c}`, x: 200 + i * 550, y: 950, width: 3, height: 3, texture: { src: img2 }, flags: { [AI]: { coinSideColor: c, coinSideHex: "#2f6fd0" } } }));
      await sc.createEmbeddedDocuments("Token", data);
      await sleep(2500);
      coins().setOverride({ x: 0.25, y: -0.9 });
      document.querySelector("#interface")?.style.setProperty("opacity", "0");
      return canvas.tokens.placeables.map((t) => `${t.name} ${JSON.stringify(coins().sideOf(t))}`);
    },
    screenOf(t) { const p = canvas.stage.worldTransform.apply({ x: t.x, y: t.y }); const s = canvas.stage.scale.x; return { x: p.x, y: p.y, w: t.w * s, h: t.h * s }; },
    async grab(t, scale = 1.5, pad = 0.18) {
      await canvas.animatePan({ x: t.center.x, y: t.center.y + t.h * 0.08, scale, duration: 0 });
      await sleep(400);
      const r = canvas.app.renderer, W = r.screen.width, H = r.screen.height;
      const rt = PIXI.RenderTexture.create({ width: W, height: H });
      r.render(canvas.stage, { renderTexture: rt });
      const full = r.extract.canvas(rt); rt.destroy(true);
      const k = full.width / W, b = CS.screenOf(t);
      const x = b.x - b.w * pad, y = b.y - b.h * pad, w = b.w * (1 + 2 * pad), h = b.h * (1 + 2 * pad + 0.15);
      const c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
      c.getContext("2d").drawImage(full, x * k, y * k, w * k, h * k, 0, 0, c.width, c.height);
      return c;
    },
    async sheet(name, items, scale = 1.5) {
      const cs = []; for (const it of items) cs.push(await CS.grab(it.t, scale));
      const cw = cs[0].width, ch = cs[0].height, top = 44;
      const out = document.createElement("canvas"); out.width = cw * cs.length; out.height = ch + top;
      const g = out.getContext("2d"); g.fillStyle = "#1e2226"; g.fillRect(0, 0, out.width, out.height);
      cs.forEach((c, i) => { g.drawImage(c, i * cw, top); g.font = "bold 24px sans-serif"; g.fillStyle = "#fff"; g.textAlign = "center"; g.fillText(items[i].label, i * cw + cw / 2, 31); });
      return save(out, name);
    },
    async band(t, name) {
      const b = coins().bandPreview(t);
      if (!b) return null;
      const img = new Image(); img.src = b.url; await img.decode();
      const S = 6, pad = 16, sw = 120;
      const out = document.createElement("canvas"); out.width = img.width * S * 2 + pad * 3 + sw; out.height = img.height * S + pad * 2 + 40;
      const g = out.getContext("2d"); g.imageSmoothingEnabled = false;
      g.fillStyle = "#1e2226"; g.fillRect(0, 0, out.width, out.height);
      const src = new Image(); src.src = t.document.texture.src; await src.decode();
      g.drawImage(src, pad, pad + 40, img.width * S, img.height * S);
      g.fillStyle = "#555"; g.fillRect(pad * 2 + img.width * S, pad + 40, img.width * S, img.height * S);
      g.drawImage(img, pad * 2 + img.width * S, pad + 40, img.width * S, img.height * S);
      const hex = (c) => (c ? `#${c.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}` : "none");
      const sx = pad * 3 + img.width * S * 2;
      [["primary", b.primary || "none"], ["edge avg", hex(b.edgeAverage)], ["picture avg", hex(b.average)]].forEach(([l, c], i) => {
        g.fillStyle = c === "none" ? "#000" : c; g.fillRect(sx, pad + 40 + i * 110, sw - pad, 70);
        g.fillStyle = "#fff"; g.font = "14px sans-serif"; g.fillText(`${l} ${c}`, sx - 4, pad + 40 + i * 110 + 88);
      });
      g.fillStyle = "#fff"; g.font = "bold 20px sans-serif";
      g.fillText("picture", pad, 34); g.fillText("edge band (primary is read here)", pad * 2 + img.width * S, 34);
      return save(out, name);
    }
  };
})();
