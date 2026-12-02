"""Stitch the browser tiles and the ComfyUI tiles of one case with the same feathered blend, then PSNR / SSIM and
side-by-side crops (Lanczos | ComfyUI | browser).

  python -I compare.py <case_id> [--prec fp16] [--crop x,y,w,h ...]    (crop in OUTPUT px)
"""
import argparse
import json
import os

import cv2
import numpy as np
from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
ap = argparse.ArgumentParser()
ap.add_argument("case")
ap.add_argument("--prec", default="fp16")
ap.add_argument("--crop", nargs="*", default=[])
o = ap.parse_args()
bdir = os.path.join(HERE, "results", f"{o.case}_{o.prec}")
cdir = os.path.join(HERE, "results", f"{o.case}_comfy")
lay = json.load(open(os.path.join(bdir, "layout.json")))
k, S, O = lay["scale"], lay["S"], lay["O"]
W, H = lay["src"]["w"] * k, lay["src"]["h"] * k


def stitch(d):
    acc = np.zeros((H, W, 3), np.float64)
    wsum = np.zeros((H, W, 1), np.float64)
    for t in lay["tiles"]:
        f = os.path.join(d, f"tile{t['idx']:03d}.png")
        if not os.path.exists(f):
            return None
        a = np.asarray(Image.open(f).convert("RGB"), np.float64)
        a = a[: t["h"] * k, : t["w"] * k]
        ox, oy, tw, th = t["x"] * k, t["y"] * k, t["w"] * k, t["h"] * k
        r = O * k

        def ramp(n, lo, hi):
            i = np.arange(n) + 0.5
            w = np.ones(n)
            if lo:
                w = np.minimum(w, i / r)
            if hi:
                w = np.minimum(w, (n - i) / r)
            return np.clip(w, 1e-3, 1)
        wx = ramp(tw, t["x"] > 0, t["x"] + t["w"] < lay["src"]["w"])
        wy = ramp(th, t["y"] > 0, t["y"] + t["h"] < lay["src"]["h"])
        w = (wy[:, None] * wx[None, :])[..., None]
        acc[oy:oy + th, ox:ox + tw] += a * w
        wsum[oy:oy + th, ox:ox + tw] += w
    return np.clip(acc / wsum, 0, 255).astype(np.uint8)


def psnr(a, b):
    m = np.mean((a.astype(np.float64) - b.astype(np.float64)) ** 2)
    return 99.0 if m == 0 else 10 * np.log10(255.0 ** 2 / m)


def ssim(a, b):
    a = cv2.cvtColor(a, cv2.COLOR_RGB2GRAY).astype(np.float64)
    b = cv2.cvtColor(b, cv2.COLOR_RGB2GRAY).astype(np.float64)
    C1, C2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    g = lambda x: cv2.GaussianBlur(x, (11, 11), 1.5)
    ma, mb = g(a), g(b)
    va, vb, cab = g(a * a) - ma * ma, g(b * b) - mb * mb, g(a * b) - ma * mb
    return float(np.mean(((2 * ma * mb + C1) * (2 * cab + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2))))


br = stitch(bdir)
cr = stitch(cdir)
src = Image.open(os.path.join(HERE, "results", "in", lay["file"])).convert("RGB")
lz = np.asarray(src.resize((W, H), Image.LANCZOS))
res = {"case": o.case, "prec": o.prec, "out": [W, H]}
Image.fromarray(br).save(os.path.join(bdir, "stitched.png"))
res["browser_vs_lanczos"] = {"psnr": round(psnr(br, lz), 2), "ssim": round(ssim(br, lz), 4)}
if cr is not None:
    Image.fromarray(cr).save(os.path.join(cdir, "stitched.png"))
    res["browser_vs_comfy"] = {"psnr": round(psnr(br, cr), 2), "ssim": round(ssim(br, cr), 4)}
    res["comfy_vs_lanczos"] = {"psnr": round(psnr(cr, lz), 2), "ssim": round(ssim(cr, lz), 4)}
    per = []
    for t in lay["tiles"]:
        a = np.asarray(Image.open(os.path.join(bdir, f"tile{t['idx']:03d}.png")).convert("RGB"))
        b = np.asarray(Image.open(os.path.join(cdir, f"tile{t['idx']:03d}.png")).convert("RGB"))
        per.append(round(psnr(a, b), 2))
    res["per_tile_psnr"] = {"min": min(per), "mean": round(float(np.mean(per)), 2), "max": max(per)}
    res["abs_diff_p99"] = float(np.percentile(np.abs(br.astype(int) - cr.astype(int)), 99))
crops = []
for c in o.crop:
    x, y, w, h = map(int, c.split(","))
    row = [lz[y:y + h, x:x + w]] + ([cr[y:y + h, x:x + w]] if cr is not None else []) + [br[y:y + h, x:x + w]]
    sep = np.full((h, 6, 3), 255, np.uint8)
    strip = row[0]
    for r in row[1:]:
        strip = np.concatenate([strip, sep, r], 1)
    crops.append(strip)
if crops:
    mw = max(c.shape[1] for c in crops)
    pad = [np.pad(c, ((0, 6), (0, mw - c.shape[1]), (0, 0)), constant_values=255) for c in crops]
    f = os.path.join(HERE, "results", f"crops_{o.case}_{o.prec}.png")
    Image.fromarray(np.concatenate(pad, 0)).save(f)
    res["crops"] = os.path.basename(f) + " (columns: Lanczos | ComfyUI | browser)"
print(json.dumps(res, indent=1))
json.dump(res, open(os.path.join(HERE, "results", f"compare_{o.case}_{o.prec}.json"), "w"), indent=1)
