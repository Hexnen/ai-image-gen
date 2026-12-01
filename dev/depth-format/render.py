"""Banding demo stills + parallax videos from the dumps of render-prep.mjs (module pipeline output).
Run: python dev/depth-format/render.py [still|video|all]
Writes out/banding-relief.png and out/parallax-*.webm (ffmpeg on PATH)."""
import json, os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
DUMP = os.path.join(HERE, "out", "dump")
OUT = os.path.join(HERE, "out")
SRC = os.path.join(HERE, "in", "src", "cecil-stedman-mx2fazo8mp5.webp")
MAX_SHIFT = 0.06   # parallax-core.mjs
FOCUS = 0.45       # viewDefaults().focus
FONT = "C:/Windows/Fonts/arial.ttf"
FONTB = "C:/Windows/Fonts/arialbd.ttf"

COLS = [("16", "16-bit PNG (today)"), ("12", "12-bit in 16-bit PNG"),
        ("8_deq", "8-bit, as the module loads it\n(auto de-quantize filter)"), ("8_raw", "8-bit raw\n(no de-quantize filter)")]


def load(name, ch="R"):
    meta = json.load(open(os.path.join(DUMP, f"{name}.json")))
    a = np.fromfile(os.path.join(DUMP, f"{name}_{ch}.f32"), dtype=np.float32)
    return a.reshape(meta["h"], meta["w"])


def relief(d, k, light=(-0.55, -0.65, 0.52)):
    """Lit relief: normal from the depth gradient (central differences, per pixel), one directional light."""
    gy, gx = np.gradient(d.astype(np.float64))
    n = np.stack([-gx * k, -gy * k, np.ones_like(d, dtype=np.float64)], -1)
    n /= np.linalg.norm(n, axis=-1, keepdims=True)
    l = np.array(light, dtype=np.float64); l /= np.linalg.norm(l)
    s = np.clip((n * l).sum(-1), 0, 1)
    return (np.clip(0.08 + 0.92 * s, 0, 1) ** (1 / 1.4) * 255).astype(np.uint8)


def font(sz, bold=False):
    return ImageFont.truetype(FONTB if bold else FONT, sz)


def still():
    k_full = 1024 * 0.35          # relief scale: depth range 0..1 = 35% of the short side (strong, so steps show)
    rows = []
    # crops in full-res map pixels (x, y, size); portrait path = half that
    face = (395, 150, 150)        # cheek / forehead / nose
    smooth = (40, 520, 150)       # background wall: a slow gradient
    rows.append(("Whole map, lit relief (full-res 1024x1536 map, float32, light from top-left)", "full", None, k_full))
    rows.append(("4x zoom: face (full-res map; softer relief scale 0.15 so the face is not clipped)", "full", face, 1024 * 0.15))
    rows.append(("4x zoom: background wall, a slow gradient (full-res map)", "full", smooth, k_full))
    rows.append(("Same wall, PORTRAIT path = what a sheet portrait uploads (box-downscaled to 512x768, RGBA16F): depth R (8x zoom)", "port", tuple(v // 2 for v in smooth), k_full / 2))
    rows.append(("Same wall, portrait path: G = the input of the module's OWN light (guided-smoothed normals source) (8x zoom)", "portG", tuple(v // 2 for v in smooth), k_full / 2))
    panel_w = 600
    tiles = []
    for title, res, crop, k in rows:
        row = []
        for key, _lab in COLS:
            if res == "portG":
                d = load(f"port_{key}", "G")
            else:
                d = load(f"{res}_{key}")
            img = relief(d, k)
            if crop:
                x, y, s = crop
                img = img[y:y + s, x:x + s]
            im = Image.fromarray(img)
            scale = panel_w / im.width
            im = im.resize((panel_w, round(im.height * scale)), Image.NEAREST if crop else Image.LANCZOS)
            row.append(im)
        tiles.append((title, row))
    pad, head = 16, 86
    W = pad + len(COLS) * (panel_w + pad)
    H = head + sum(40 + r[0].height + pad for _, r in tiles) + 60
    canvas = Image.new("RGB", (W, H), (24, 24, 28))
    dr = ImageDraw.Draw(canvas)
    dr.text((pad, 10), "Depth precision: lit relief of cecil-stedman (generative map) - the module's own decode + conditionDepth", fill=(240, 240, 240), font=font(26, True))
    for i, (_k, lab) in enumerate(COLS):
        dr.multiline_text((pad + i * (panel_w + pad), 44), lab, fill=(255, 210, 120), font=font(19, True), spacing=2)
    y = head
    for title, row in tiles:
        dr.text((pad, y + 10), title, fill=(200, 200, 210), font=font(19))
        y += 40
        for i, im in enumerate(row):
            canvas.paste(im, (pad + i * (panel_w + pad), y))
        y += row[0].height + pad
    dr.text((pad, y + 5), "Relief exaggerated on purpose (depth range = 35% of the short side, raw per-pixel normals): a stress view, much harsher than anything the parallax shows.",
            fill=(170, 170, 180), font=font(17))
    dr.text((pad, y + 30), "Crops are nearest-neighbour zooms. Rows 1-3: full map in float; rows 4-5: exactly what a sheet portrait uploads to the GPU.", fill=(170, 170, 180), font=font(17))
    p = os.path.join(OUT, "banding-relief.png")
    canvas.save(p, optimize=True)
    print("wrote", p, canvas.size)


# ---------------- parallax video (CPU replica of the shader's ray march: parallax-core marchRay) ----------------

def bilinear(a, x, y):
    h, w = a.shape[:2]
    x = np.clip(x, 0, w - 1); y = np.clip(y, 0, h - 1)
    x0 = np.floor(x).astype(np.int32); y0 = np.floor(y).astype(np.int32)
    x1 = np.minimum(x0 + 1, w - 1); y1 = np.minimum(y0 + 1, h - 1)
    tx = x - x0; ty = y - y0
    if a.ndim == 3:
        tx = tx[..., None]; ty = ty[..., None]
    return (a[y0, x0] * (1 - tx) + a[y0, x1] * tx) * (1 - ty) + (a[y1, x0] * (1 - tx) + a[y1, x1] * tx) * ty


def march(H, img, offx, offy, steps, gx, gy, refine=6):
    """Screen pixel (gx, gy) -> source position where the ray meets the height field (near = 1 first)."""
    at = lambda hh: (gx - offx * (hh - FOCUS), gy - offy * (hh - FOCUS))
    hit = np.full(gx.shape, -1.0); hprev = np.ones(gx.shape)
    for i in range(steps + 1):
        hh = 1 - i / steps
        sx, sy = at(hh)
        inside = (bilinear(H, sx, sy) >= hh) & (hit < 0)
        hit[inside] = hh
        hprev[(hit < 0)] = hh
    lo = np.where(hit < 0, 0.0, hit); hi = np.where(hit < 0, 0.0, hprev)
    for _ in range(refine):
        mid = (lo + hi) / 2
        sx, sy = at(mid)
        ok = bilinear(H, sx, sy) >= mid
        lo = np.where(ok, mid, lo); hi = np.where(ok, hi, mid)
    sx, sy = at((lo + hi) / 2)
    return bilinear(img, sx, sy)


def video(strength_mult, label, outname, crop=None, zoom=1, seconds=4, fps=30):
    Hs = {k: load(f"port_{k}") for k, _ in COLS}
    h, w = Hs["16"].shape
    img = np.asarray(Image.open(SRC).convert("RGB").resize((w, h), Image.LANCZOS), dtype=np.float32)
    shift_px = strength_mult * MAX_SHIFT * min(w, h)   # offsetFor: strength x MAX_SHIFT x short side (texture px)
    steps = int(min(64, max(8, np.ceil(shift_px / 1.5) + 6)))   # stepsFor
    if crop:
        x0, y0, cs = crop
        gy, gx = np.mgrid[y0:y0 + cs, x0:x0 + cs].astype(np.float64)
    else:
        gy, gx = np.mgrid[0:h, 0:w].astype(np.float64)
    pw = gx.shape[1] * zoom; ph = gx.shape[0] * zoom
    pad, head = 10, 70
    W = pad + len(COLS) * (pw + pad); Hh = head + ph + pad
    W += W % 2; Hh += Hh % 2
    tmp = os.path.join(OUT, "tmp", outname)
    os.makedirs(tmp, exist_ok=True)
    n = seconds * fps
    for f in range(n):
        t = 2 * np.pi * f / n
        lx, ly = np.cos(t), np.sin(t) * 0.6      # camera circling (full tilt left/right, 60% up/down)
        offx, offy = lx * shift_px, ly * shift_px
        canvas = Image.new("RGB", (W, Hh), (24, 24, 28))
        dr = ImageDraw.Draw(canvas)
        dr.text((pad, 6), label, fill=(240, 240, 240), font=font(20, True))
        for i, (k, lab) in enumerate(COLS):
            out = march(Hs[k], img, offx, offy, steps, gx, gy)
            im = Image.fromarray(np.clip(out, 0, 255).astype(np.uint8))
            if zoom != 1:
                im = im.resize((pw, ph), Image.NEAREST)
            canvas.paste(im, (pad + i * (pw + pad), head))
            dr.text((pad + i * (pw + pad), 34), lab.replace("\n", " "), fill=(255, 210, 120), font=font(15 if pw < 600 else 17, True))
        canvas.save(os.path.join(tmp, f"f{f:04d}.png"))
        if f % 20 == 0:
            print(outname, f, "/", n, flush=True)
    p = os.path.join(OUT, outname)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-framerate", str(fps), "-i", os.path.join(tmp, "f%04d.png"),
                    "-c:v", "libvpx-vp9", "-crf", "18", "-b:v", "0", "-pix_fmt", "yuv420p", "-row-mt", "1", p], check=True)
    print("wrote", p, (W, Hh), "shift px", shift_px, "steps", steps)


if __name__ == "__main__":
    what = sys.argv[1] if len(sys.argv) > 1 else "all"
    if what in ("still", "all"):
        still()
    if what in ("video", "all", "v1"):
        video(0.5, "Parallax at the module's DEFAULT strength 0.5 (max shift 3% of short side = 15 px here), sheet-portrait path 512x768, CPU replica of the ray march",
              "parallax-default.webm")
    if what in ("video", "all", "v2"):
        video(3.0, "EXAGGERATED: 6x the default shift (= strength 3, above the slider max 1), face crop zoomed 3x - stress test only",
              "parallax-exaggerated-6x-face.webm", crop=(150, 50, 150), zoom=3)
