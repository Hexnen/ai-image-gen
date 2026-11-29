"""Local background removal (ToonOut = BiRefNet fine-tuned on anime / comic art), $0, no network.

Writes next to each input picture (or into --out):
  <stem>_cutout.webp   lossless WebP, RGBA, same size as the input, straight alpha, edge colour decontaminated
  <stem>_mask.png      8-bit alpha mask (the same alpha; usable as a depth mask)

Usage (run with -I so nothing next to the pictures can shadow a module):
  python -I tools/cutout.py <picture> [<picture> ...] [--out DIR] [--models DIR] [--cpu] [--no-decontam]

Models (nothing is downloaded): DIR (default %USERPROFILE%/.cache/birefnet-test) must hold
  code/birefnet.py + code/BiRefNet_config.py   official ZhengPeng7/BiRefNet model code (MIT)
  toonout/birefnet_finetuned_toonout.pth       ToonOut weights (MIT; dataset CC-BY 4.0)
Needs Python packages torch, timm, transformers, numpy, Pillow (opencv-python optional, faster blur).
Proposal: modules/moinens-talking-heads/dev/proposal.md §7.
"""
import argparse
import os
import re
import sys
import time

import numpy as np
from PIL import Image

MEAN = np.array([0.485, 0.456, 0.406], np.float32)
STD = np.array([0.229, 0.224, 0.225], np.float32)
RES = 1024


def load_model(models, cpu=False):
    import torch
    code = os.path.join(models, "code")
    weights = os.path.join(models, "toonout", "birefnet_finetuned_toonout.pth")
    for p in (os.path.join(code, "birefnet.py"), os.path.join(code, "BiRefNet_config.py"), weights):
        if not os.path.isfile(p):
            sys.exit(f"missing {p} (nothing is downloaded; see the header of this script)")
    sys.path.insert(0, code)
    from birefnet import BiRefNet
    from BiRefNet_config import BiRefNetConfig
    model = BiRefNet(BiRefNetConfig(bb_pretrained=False))
    sd = torch.load(weights, map_location="cpu", weights_only=True)
    if isinstance(sd, dict) and "state_dict" in sd:
        sd = sd["state_dict"]
    sd = {re.sub(r"squeeze_(\d+)", r"squeeze_module.\1", k.replace("module.", "").replace("_orig_mod.", "")): v for k, v in sd.items()}
    missing, unexpected = model.load_state_dict(sd, strict=False)
    if missing:
        sys.exit(f"weights incomplete: {len(missing)} missing keys (e.g. {missing[:3]})")
    if unexpected:
        print(f"note: {len(unexpected)} unexpected keys ignored", flush=True)
    dev = "cuda" if torch.cuda.is_available() and not cpu else "cpu"
    model = model.to(dev).eval()
    if dev == "cuda":
        model = model.half()
    return model, dev


def predict(model, dev, img):
    import torch
    x = np.asarray(img.convert("RGB").resize((RES, RES), Image.BICUBIC), np.float32) / 255.0
    x = ((x - MEAN) / STD).transpose(2, 0, 1)[None]
    t = torch.from_numpy(np.ascontiguousarray(x)).to(dev)
    if dev == "cuda":
        t = t.half()
    with torch.no_grad():
        out = model(t)[-1].float().sigmoid().cpu().numpy().squeeze()
    a = Image.fromarray((out * 255).round().clip(0, 255).astype(np.uint8)).resize(img.size, Image.BICUBIC)
    return np.asarray(a, np.float32) / 255.0


def box_blur(x, r):
    """Mean over a (2r+1)^2 window (edges clamped). x: HxW or HxWxC float32."""
    try:
        import cv2
        return cv2.blur(x, (2 * r + 1, 2 * r + 1), borderType=cv2.BORDER_REPLICATE)
    except ImportError:
        pad = [(r, r), (r, r)] + [(0, 0)] * (x.ndim - 2)
        p = np.pad(x, pad, mode="edge")
        c = np.cumsum(np.cumsum(p, 0), 1)
        c = np.pad(c, [(1, 0), (1, 0)] + [(0, 0)] * (x.ndim - 2))
        k = 2 * r + 1
        h, w = x.shape[:2]
        return (c[k:k + h, k:k + w] - c[:h, k:k + w] - c[k:k + h, :w] + c[:h, :w]) / (k * k)


def drop_specks(a, frac=0.0002):
    """Clear tiny isolated islands of the mask (background specks), smaller than `frac` of the picture."""
    try:
        import cv2
    except ImportError:
        return a
    n, lab, st, _ = cv2.connectedComponentsWithStats((a > 0.05).astype(np.uint8), connectivity=8)
    small = [i for i in range(1, n) if st[i, cv2.CC_STAT_AREA] < frac * a.size]
    if small:
        a = a.copy()
        a[np.isin(lab, small)] = 0
    return a


def decontaminate(rgb, a):
    """Foreground colour in soft edges without the old background (blur-fusion estimate, Germer et al. 2020)."""
    a3 = a[..., None]
    F, B = rgb, rgb
    for r in (90, 6):
        ba = box_blur(a, r)[..., None]
        bF = box_blur(F * a3, r) / (ba + 1e-5)
        bB = box_blur(B * (1 - a3), r) / ((1 - ba) + 1e-5)
        F = np.clip(bF + a3 * (rgb - a3 * bF - (1 - a3) * bB), 0, 1)
        B = bB
    # opaque pixels keep their exact colour; only the soft edge (and the fully transparent rest) is replaced
    w = np.clip((a3 - 0.98) / 0.02, 0, 1)
    return F * (1 - w) + rgb * w


def cutout(model, dev, path, out_dir=None, decontam=True):
    img = Image.open(path)
    img.load()
    rgb_img = img.convert("RGB")
    t = time.time()
    a = drop_specks(predict(model, dev, rgb_img))
    rgb = np.asarray(rgb_img, np.float32) / 255.0
    if decontam:
        rgb = decontaminate(rgb, a)
    rgba = np.dstack([rgb, a])
    out = Image.fromarray((rgba * 255).round().clip(0, 255).astype(np.uint8), "RGBA")
    stem = os.path.splitext(os.path.basename(path))[0]
    d = out_dir or os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)
    cut = os.path.join(d, f"{stem}_cutout.webp")
    # exact=True keeps the RGB of transparent pixels (the decontaminated colour; no dark fringe under bilinear sampling)
    out.save(cut, lossless=True, quality=100, method=6, exact=True)
    mask = os.path.join(d, f"{stem}_mask.png")
    Image.fromarray((a * 255).round().astype(np.uint8)).save(mask)
    clear = float((a < 10 / 255).mean())
    print(f"{path} -> {cut} ({img.size[0]}x{img.size[1]}, {time.time() - t:.1f}s, transparent {clear:.0%})", flush=True)
    return cut, mask


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pictures", nargs="+")
    ap.add_argument("--out", default=None, help="output folder (default: next to each picture)")
    ap.add_argument("--models", default=os.path.join(os.path.expanduser("~"), ".cache", "birefnet-test"))
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--no-decontam", action="store_true", help="keep the original RGB in soft edges")
    o = ap.parse_args()
    model, dev = load_model(o.models, o.cpu)
    print(f"ToonOut on {dev}", flush=True)
    for p in o.pictures:
        cutout(model, dev, p, o.out, not o.no_decontam)


if __name__ == "__main__":
    main()
