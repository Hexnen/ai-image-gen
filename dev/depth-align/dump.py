# Decode the files of one image into raw arrays for the Node runner (no network, read-only on the owner's data).
# usage: python -I dump.py <picture> <candidate> <outdir> [<reference depth png>]
import sys, json, numpy as np
from PIL import Image
pic, cand, out = sys.argv[1], sys.argv[2], sys.argv[3]
ref = sys.argv[4] if len(sys.argv) > 4 else None
p = np.asarray(Image.open(pic).convert('RGBA'), dtype=np.uint8)
c = np.asarray(Image.open(cand).convert('RGBA'), dtype=np.uint8)
p.tofile(out + '/pic.rgba'); c.tofile(out + '/cand.rgba')
meta = {'w': p.shape[1], 'h': p.shape[0], 'cw': c.shape[1], 'ch': c.shape[0]}
if ref:
    r = np.asarray(Image.open(ref)).astype(np.float32)
    r = r / (65535.0 if r.max() > 255 else 255.0)
    if r.ndim == 3: r = r[..., :3].mean(-1)
    r.astype('<f4').tofile(out + '/ref.f32'); meta['ref'] = True
json.dump(meta, open(out + '/meta.json', 'w'))
print(meta)
