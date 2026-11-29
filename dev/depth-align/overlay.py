# Before/after overlay: picture + silhouette edges of the reference map (green), the generative map (red, before) and
# the aligned map (red, after); plus the three maps. usage: python -I overlay.py <dir>
import sys, json, numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
d = sys.argv[1]; m = json.load(open(d + '/meta.json')); w, h = m['w'], m['h']
pic = np.fromfile(d + '/pic.rgba', np.uint8).reshape(h, w, 4)[..., :3]
def otsu(x):
    lo, hi = np.percentile(x, .5), np.percentile(x, 99.5)
    b = np.clip(((x - lo) / (hi - lo + 1e-9) * 255.999).astype(int), 0, 255).ravel()
    hist = np.bincount(b, minlength=256).astype(float); n = hist.sum(); i = np.arange(256)
    wB = np.cumsum(hist); sB = np.cumsum(hist * i); wF = n - wB
    with np.errstate(all='ignore'): v = wB * wF * (sB / wB - (sB[-1] - sB) / wF) ** 2
    t = np.nanargmax(v); return x > lo + (t + 1) / 256 * (hi - lo)
def edge(M): return M ^ ndi.binary_erosion(M, iterations=2)
def load(n): return np.fromfile(d + '/' + n, '<f4').reshape(h, w)
gen, ali = load('gen_post.f32'), load('aligned_post.f32')
ref = load('ref.f32') if m.get('ref') else None
def over(maps):
    o = pic.astype(float) * 0.8
    for M, col in maps:
        e = ndi.binary_dilation(edge(otsu(M)), iterations=1); o[e] = col
    return Image.fromarray(o.astype(np.uint8))
W = 420; H = round(h * W / w)
tiles = []
if ref is not None: tiles += [over([(ref, (0, 255, 0)), (gen, (255, 40, 40))]), over([(ref, (0, 255, 0)), (ali, (255, 40, 40))])]
g8 = lambda X: Image.fromarray((np.clip(X, 0, 1) * 255).astype(np.uint8)).convert('RGB')
tiles += [g8(gen), g8(ali)] + ([g8(ref)] if ref is not None else [])
labels = (['before: ref green / generative red', 'after: ref green / aligned red'] if ref is not None else []) + ['generative (as saved)', 'aligned'] + (['reference (browser)'] if ref is not None else [])
sheet = Image.new('RGB', (W * len(tiles), H + 24), (20, 20, 20)); dr = ImageDraw.Draw(sheet)
for k, (t, lab) in enumerate(zip(tiles, labels)):
    sheet.paste(t.resize((W, H), Image.LANCZOS), (k * W, 24)); dr.text((k * W + 6, 5), lab, fill=(230, 230, 230))
sheet.save(d + '/overlay_before_after.png'); print('ok', sheet.size)
