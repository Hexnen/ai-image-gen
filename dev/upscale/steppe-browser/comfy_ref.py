"""ComfyUI reference for a browser run: the SAME padded tiles (layout.json of a run-bench.mjs case), the same seed
(tile index + 1), hff 0.9, steps 0, guidance 1, the module's graph (steppe-core.mjs steppeGraph). Small jobs only
(<= 1024 px output per tile); POST /free at the end. Stops when available RAM < 2 GB.

  python -I comfy_ref.py results/<case>_fp16/layout.json      -> results/<case>_comfy/tileNNN.png + times.json
"""
import io
import json
import os
import sys
import time
import urllib.request
import uuid

import numpy as np
from PIL import Image

COMFY = "http://127.0.0.1:8188"
HERE = os.path.dirname(os.path.abspath(__file__))


def free_mb():
    import ctypes

    class MS(ctypes.Structure):
        _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong), ("a", ctypes.c_ulonglong), ("b", ctypes.c_ulonglong),
                    ("c", ctypes.c_ulonglong), ("d", ctypes.c_ulonglong), ("e", ctypes.c_ulonglong)]
    m = MS()
    m.dwLength = ctypes.sizeof(MS)
    ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return m.ullAvailPhys / 2**20


def req(path, data=None, ctype=None, method=None):
    r = urllib.request.Request(COMFY + path, data=data, method=method)
    if ctype:
        r.add_header("Content-Type", ctype)
    with urllib.request.urlopen(r, timeout=600) as f:
        return f.read()


def upload(png_bytes, name):
    b = uuid.uuid4().hex
    body = (f"--{b}\r\nContent-Disposition: form-data; name=\"image\"; filename=\"{name}\"\r\nContent-Type: image/png\r\n\r\n").encode() \
        + png_bytes + f"\r\n--{b}\r\nContent-Disposition: form-data; name=\"overwrite\"\r\n\r\ntrue\r\n--{b}--\r\n".encode()
    return json.loads(req("/upload/image", body, f"multipart/form-data; boundary={b}"))["name"]


def graph(image, passes, seed, hff=0.9):
    g = {"1": {"class_type": "LoadImage", "inputs": {"image": image}},
         "2": {"class_type": "VAELoader", "inputs": {"vae_name": "flux2-vae.safetensors"}},
         "3": {"class_type": "VAEEncode", "inputs": {"pixels": ["1", 0], "vae": ["2", 0]}},
         "4": {"class_type": "SteppeLoadUpscaler", "inputs": {"model_name": "steppe_flux_2_200M_1step.safetensors", "dtype": "auto"}}}
    last = ["3", 0]
    for i in range(passes):
        g[str(10 + i)] = {"class_type": "SteppeUpscaleLatent", "inputs": {"upscaler": ["4", 0], "latent": last, "spatial": True, "temporal": False,
                                                                       "hff": hff, "guidance": 1, "steps": 0, "seed": seed}}
        last = [str(10 + i), 0]
    g["20"] = {"class_type": "VAEDecode", "inputs": {"samples": last, "vae": ["2", 0]}}
    g["30"] = {"class_type": "PreviewImage", "inputs": {"images": ["20", 0]}}
    return g


def padded_tile(img, t, S):
    a = np.asarray(img.crop((t["x"], t["y"], t["x"] + t["w"], t["y"] + t["h"])))
    a = np.pad(a, ((0, S - t["h"]), (0, S - t["w"]), (0, 0)), mode="edge")
    return a


def main():
    lay_path = sys.argv[1]
    lay = json.load(open(lay_path))
    out = os.path.join(HERE, "results", f"{lay['id']}_comfy")
    os.makedirs(out, exist_ok=True)
    img = Image.open(os.path.join(HERE, "results", "in", lay["file"])).convert("RGB")
    passes = 1 if lay["scale"] == 2 else 2
    only = [int(x) for x in sys.argv[2:]]
    times = {}
    cid = "steppe-browser-ref"
    try:
        for t in lay["tiles"]:
            if only and t["idx"] not in only:
                continue
            f = free_mb()
            if f < 2000:
                print(f"available RAM {f:.0f} MB < 2000 MB: stopping")
                break
            buf = io.BytesIO()
            Image.fromarray(padded_tile(img, t, lay["S"])).save(buf, "PNG")
            name = upload(buf.getvalue(), f"sbref_{lay['id']}_{t['idx']}.png")
            t0 = time.time()
            pid = json.loads(req("/prompt", json.dumps({"prompt": graph(name, passes, t["idx"] + 1, lay["hff"]), "client_id": cid}).encode(),
                                 "application/json"))["prompt_id"]
            while True:
                h = json.loads(req(f"/history/{pid}"))
                if pid in h and (h[pid].get("status", {}).get("completed") or h[pid].get("status", {}).get("status_str") == "error"):
                    break
                time.sleep(0.5)
            dt = time.time() - t0
            e = h[pid]
            if e["status"].get("status_str") == "error":
                print("error", t["idx"], json.dumps(e["status"])[:500])
                break
            im = next(iter(e["outputs"].values()))["images"][0]
            data = req(f"/view?filename={urllib.parse.quote(im['filename'])}&subfolder={im.get('subfolder', '')}&type={im.get('type', 'temp')}")
            open(os.path.join(out, f"tile{t['idx']:03d}.png"), "wb").write(data)
            times[t["idx"]] = round(dt, 2)
            print("tile", t["idx"], f"{dt:.2f}s", flush=True)
    finally:
        req("/free", json.dumps({"unload_models": True, "free_memory": True}).encode(), "application/json")
        json.dump(times, open(os.path.join(out, "times.json"), "w"))
        print("freed; times", times)


import urllib.parse  # noqa: E402

if __name__ == "__main__":
    main()
