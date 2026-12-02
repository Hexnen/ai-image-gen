"""Shared loaders and export wrappers for the Steppe-in-the-browser feasibility study.

Loads the FLUX.2 VAE through ComfyUI's own code (comfy.sd.VAE) and the Steppe 1-step model through the node pack's
own code (steppe.model.load_upscaler_file), both from the local files only. Nothing is downloaded.

Wrappers (fixed tile shapes; every tensor is NCHW float32 unless the model is cast to half):
  EncodeWrap  image [1,3,H,W] 0..1            -> latent [1,32,H/8,W/8]  (Steppe "model space": unpacked, BN-normalised)
  SteppeWrap  source [1,32,h,w], noise [1,32,2h,2w], hff [1] -> latent [1,32,2h,2w] (same space)
  DecodeWrap  latent [1,32,H,W]               -> image [1,3,8H,8W] 0..1
"""
import os
import sys

COMFY = r"C:\Users\santa\ComfyUI"
STEPPE_DIR = os.path.join(COMFY, "custom_nodes", "ComfyUI-Steppe")
VAE_PATH = os.path.join(COMFY, "models", "vae", "flux2-vae.safetensors")
STEPPE_PATH = os.path.join(COMFY, "models", "latent_upscale_models", "steppe_flux_2_200M_1step.safetensors")

_argv = sys.argv
sys.argv = [sys.argv[0]]          # comfy.cli_args parses sys.argv on import
sys.path.insert(0, COMFY)
sys.path.insert(0, STEPPE_DIR)
import torch  # noqa: E402
import torch.nn as nn  # noqa: E402
import torch.nn.functional as F  # noqa: E402

import comfy.sd  # noqa: E402
import comfy.utils  # noqa: E402
from steppe.model import load_upscaler_file  # noqa: E402
from steppe import flux_transformer as FT  # noqa: E402
sys.argv = _argv

# ComfyUI's fused CUDA kernels (comfy_kitchen) have no ONNX export: the plain torch path, same maths
import comfy.ldm.modules.diffusionmodules.model as _VM  # noqa: E402
_VM.fused_norm_served = lambda *a, **k: False


def free_mb():
    try:
        import ctypes

        class MS(ctypes.Structure):
            _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                        ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong), ("x", ctypes.c_ulonglong)]
        m = MS()
        m.dwLength = ctypes.sizeof(MS)
        ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
        return m.ullAvailPhys / 2**20
    except Exception:
        return -1


def guard(label="", floor=2000):
    """The owner's rule: stop when available RAM falls under ~2 GB."""
    f = free_mb()
    print(f"[mem] {label}: {f:.0f} MB available", flush=True)
    if 0 <= f < floor:
        raise SystemExit(f"available RAM {f:.0f} MB < {floor} MB: stopping ({label})")


def start_watchdog(floor=2000, period=0.5):
    """Kill this process at once when available RAM falls under `floor` MB (checked twice a second)."""
    import threading
    import time

    def run():
        while True:
            f = free_mb()
            if 0 <= f < floor:
                print(f"[mem] watchdog: available RAM {f:.0f} MB < {floor} MB, exiting", flush=True)
                os._exit(3)
            time.sleep(period)

    threading.Thread(target=run, daemon=True).start()


LEAN = torch.device("cuda") if torch.cuda.is_available() else torch.device("cpu")


def load_vae(device=LEAN):
    """Built and loaded straight on `device` (the GPU by default) so the host RAM peak stays small."""
    from safetensors.torch import load_file
    sd = load_file(VAE_PATH, device=str(device))
    with torch.device(device):
        vae = comfy.sd.VAE(sd=sd, device=device)
    m = vae.first_stage_model.to(device).float().eval().requires_grad_(False)
    del sd
    return m


def load_steppe(device=LEAN, dtype=torch.float32):
    """Same as steppe.model.load_upscaler_file, but built and loaded on `device`."""
    from safetensors.torch import load_file
    from steppe.model import parse_model_info, read_metadata, build_model
    info = parse_model_info(STEPPE_PATH, read_metadata(STEPPE_PATH))
    with torch.device(device):
        model = build_model(info)
    model.load_state_dict(load_file(STEPPE_PATH, device=str(device)))
    return model.to(dtype).eval().requires_grad_(False)


def steppe_info():
    from steppe.model import parse_model_info, read_metadata
    return parse_model_info(STEPPE_PATH, read_metadata(STEPPE_PATH))


def unpack(z):
    """[1, 128, h, w] (c pi pj) -> [1, 32, 2h, 2w]"""
    b, c, h, w = z.shape
    z = z.reshape(b, c // 4, 2, 2, h, w).permute(0, 1, 4, 2, 5, 3)
    return z.reshape(b, c // 4, h * 2, w * 2)


def pack(z):
    """[1, 32, H, W] -> [1, 128, H/2, W/2] (c pi pj)"""
    b, c, h, w = z.shape
    z = z.reshape(b, c, h // 2, 2, w // 2, 2).permute(0, 1, 3, 5, 2, 4)
    return z.reshape(b, c * 4, h // 2, w // 2)


class EncodeWrap(nn.Module):
    def __init__(self, vae):
        super().__init__()
        self.vae = vae
        m = vae.bn.running_mean.float()
        s = torch.sqrt(vae.bn.running_var.float() + vae.bn_eps)
        # BN on the packed channels == per (channel, row parity, column parity) on the unpacked grid
        self.register_buffer("mean", m.view(1, 32, 2, 2))
        self.register_buffer("inv", (1.0 / s).view(1, 32, 2, 2))

    def forward(self, image):
        x = image * 2.0 - 1.0
        z = self.vae.quant_conv(self.vae.encoder(x))
        z = z[:, :32]                                   # DiagonalGaussian mode (mean)
        b, c, H, W = z.shape
        mean = self.mean.repeat(1, 1, H // 2, W // 2)
        inv = self.inv.repeat(1, 1, H // 2, W // 2)
        return (z - mean) * inv


class DecodeWrap(nn.Module):
    def __init__(self, vae):
        super().__init__()
        self.vae = vae
        m = vae.bn.running_mean.float()
        s = torch.sqrt(vae.bn.running_var.float() + vae.bn_eps)
        self.register_buffer("mean", m.view(1, 32, 2, 2))
        self.register_buffer("std", s.view(1, 32, 2, 2))

    def forward(self, latent):
        b, c, H, W = latent.shape
        z = latent * self.std.repeat(1, 1, H // 2, W // 2) + self.mean.repeat(1, 1, H // 2, W // 2)
        x = self.vae.decoder(self.vae.post_quant_conv(z))
        return ((x + 1.0) * 0.5).clamp(0.0, 1.0)


class SteppeWrap(nn.Module):
    """One 1-step Steppe pass (sample_single_step + from_residual), guidance 1, sigma 1."""

    def __init__(self, model):
        super().__init__()
        self.m = model

    def forward(self, source, noise, hff):
        m = self.m
        sig = torch.ones_like(hff)
        guidance = torch.ones_like(hff)
        mask = torch.ones_like(hff, dtype=torch.bool)
        v = m(noise[:, :, None], sig, source[:, :, None], hff, mask, guidance)[:, :, 0]
        residual = noise.float() - v.float()
        base = F.interpolate(source.float(), scale_factor=2, mode="bilinear", align_corners=False)
        scale = torch.tensor(m.config.residual_std, dtype=torch.float32).view(1, 32, 1, 1)
        return base + scale * residual


def torch_randn(seed, shape):
    g = torch.Generator().manual_seed(seed)
    return torch.randn(shape, generator=g)
