"""Load both models, print their shape facts, and check the wrappers against the original code paths on a small crop."""
import time
import numpy as np
from PIL import Image
from steppe_common import *  # noqa
from steppe.sampling import UpscaleSettings

guard("start")
vae = load_vae()
guard("vae loaded")
st = load_steppe()
guard("steppe loaded")
nv = sum(p.numel() for p in vae.parameters())
ne = sum(p.numel() for p in vae.encoder.parameters()) + sum(p.numel() for p in vae.quant_conv.parameters())
nd = sum(p.numel() for p in vae.decoder.parameters()) + sum(p.numel() for p in vae.post_quant_conv.parameters())
ns = sum(p.numel() for p in st.parameters())
print("vae params", nv, "enc", ne, "dec", nd, "steppe", ns)
print("steppe config", st.config)
print("decoder conv_in", vae.decoder.conv_in, "mid attn", type(vae.decoder.mid.attn_1).__name__)
print("enc fused_norm", getattr(vae.encoder, "fused_norm", None))

img = Image.open(r"C:\Users\santa\AppData\Local\FoundryVTT\Data\worlds\invincible\portraits\szara-wampirzyca.png").convert("RGB")
print("portrait size", img.size)
crop = np.asarray(img.crop((300, 300, 556, 556)), dtype=np.float32) / 255.0
x = torch.from_numpy(crop).permute(2, 0, 1)[None]

# reference path: ComfyUI encode -> Steppe upscale (sampling.upscale_latents) -> ComfyUI decode
from steppe.model import SteppeUpscaler, parse_model_info, read_metadata
info = parse_model_info(STEPPE_PATH, read_metadata(STEPPE_PATH))
ups = SteppeUpscaler(st, info)
t = time.time()
with torch.no_grad():
    zc = vae.encode(x * 2 - 1)                         # [1,128,16,16]
    zu = ups.upscale(zc, UpscaleSettings(hff=0.9, guidance=1.0, steps=None, seed=0), device="cpu")
    ref = ((vae.decode(zu) + 1) / 2).clamp(0, 1)
print("ref path", time.time() - t, zc.shape, zu.shape, ref.shape)

enc, dec, sw = EncodeWrap(vae), DecodeWrap(vae), SteppeWrap(st)
with torch.no_grad():
    l = enc(x)
    print("enc vs comfy (unpacked)", (l - unpack(zc)).abs().max().item())
    noise = torch_randn(0, (1, 32, l.shape[2] * 2, l.shape[3] * 2))
    l2 = sw(l, noise, torch.tensor([0.9]))
    print("steppe vs upscale_latents", (l2 - unpack(zu)).abs().max().item())
    out = dec(l2)
    print("decode vs comfy", (out - ref).abs().max().item())
guard("end")
