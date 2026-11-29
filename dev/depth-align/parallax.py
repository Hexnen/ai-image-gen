# Short parallax comparison webm: the picture displaced by three depth maps side by side (saved generative / aligned /
# browser). Simple backward-mapped displacement (not the module's shader): enough to see where the map sits.
# usage: python -I parallax.py <dir> <saved generative png> <browser png>
import sys, json, subprocess, numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as ndi
d, gpath, bpath = sys.argv[1], sys.argv[2], sys.argv[3]
m = json.load(open(d + '/meta.json')); w, h = m['w'], m['h']
k = 0.4; W, H = int(w * k) // 2 * 2, int(h * k) // 2 * 2
pic = np.asarray(Image.fromarray(np.fromfile(d + '/pic.rgba', np.uint8).reshape(h, w, 4)[..., :3]).resize((W, H), Image.LANCZOS)).astype(np.float32)
def load16(p):
    a = np.asarray(Image.open(p)).astype(np.float32); a /= 65535 if a.max() > 255 else 255
    return np.asarray(Image.fromarray(a).resize((W, H), Image.BILINEAR))
ali = np.asarray(Image.fromarray(np.fromfile(d + '/aligned_post.f32', '<f4').reshape(h, w)).resize((W, H), Image.BILINEAR))
maps = [('generative as saved', load16(gpath)), ('generative ALIGNED', ali), ('browser (reference)', load16(bpath))]
yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
frames, n = [], 60
for f in range(n):
    t = 2 * np.pi * f / n; ox, oy = np.sin(t) * 0.035 * W, np.cos(t) * 0.012 * H
    row = []
    for lab, D in maps:
        off = D - 0.5
        out = np.stack([ndi.map_coordinates(pic[..., c], [yy - off * oy, xx - off * ox], order=1, mode='nearest') for c in range(3)], -1)
        im = Image.fromarray(out.clip(0, 255).astype(np.uint8)); ImageDraw.Draw(im).text((6, 6), lab, fill=(255, 255, 0))
        row.append(np.asarray(im))
    frames.append(np.concatenate(row, 1))
fh, fw = frames[0].shape[:2]
p = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{fw}x{fh}', '-r', '30', '-i', '-',
                      '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '32', '-pix_fmt', 'yuv420p', d + '/parallax_compare.webm'], stdin=subprocess.PIPE)
for _ in range(2):
    for fr in frames: p.stdin.write(fr.tobytes())
p.stdin.close(); p.wait(); print('webm', fw, fh, p.returncode)
Image.fromarray(frames[n // 4]).save(d + '/parallax_frame.png')
