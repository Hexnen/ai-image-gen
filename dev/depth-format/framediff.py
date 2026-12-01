"""Pixel difference between the 16-bit panel and the others in the rendered (pre-encode) video frames."""
import glob, os, sys
import numpy as np
from PIL import Image
d = sys.argv[1]; pw = int(sys.argv[2]); ph = int(sys.argv[3]); pad, head = 10, 70
fr = sorted(glob.glob(os.path.join(d, "f*.png")))[::10]
names = ["12", "8 deq", "8 raw"]
acc = {n: [] for n in names}
for f in fr:
    a = np.asarray(Image.open(f), dtype=np.int16)
    P = [a[head:head + ph, pad + i * (pw + pad): pad + i * (pw + pad) + pw] for i in range(4)]
    for i, n in enumerate(names):
        df = np.abs(P[i + 1] - P[0]).max(-1)
        acc[n].append((df.mean(), np.percentile(df, 99.9), df.max(), (df > 8).mean()))
for n in names:
    v = np.array(acc[n])
    print(f"{n}: mean |diff| {v[:,0].mean():.3f}/255, p99.9 {v[:,1].max():.1f}, max {v[:,2].max():.0f}, share >8/255 {100*v[:,3].max():.3f}%")
