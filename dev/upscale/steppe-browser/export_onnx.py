"""Export the FLUX.2 VAE encoder, decoder and the Steppe 1-step model to ONNX as chains of small fixed-shape segments.

Why segments: ONNX Runtime Web (WebGPU) does not reuse a buffer inside one run, so one run of a whole VAE decoder or
the whole 18-block transformer would hold the sum of all its intermediates (see tools/split-onnx.py). Each segment is
its own session; the page runs them in a row and keeps the tensors between them on the GPU.

Nothing is downloaded. Uses the system Python's torch (legacy TorchScript exporter, dynamo=False; the `onnx` package
is not needed for that). Weights are stored inside each segment (no weight sharing is needed: every block has its own).

Usage:
  python -I export_onnx.py enc   --size 512            [--fp32] [--out DIR]
  python -I export_onnx.py dec   --lat 128             [--fp32] [--out DIR]
  python -I export_onnx.py steppe --lat 64              [--fp32] [--q8] [--out DIR]
  (--lat for steppe = SOURCE latent side (unpacked, 1/8 of the source px); the output latent is 2x.)

Writes <out>/<name>.sNN.onnx and <out>/<name>.json  {"segments":[{"file","inputs","outputs","bytes"}], "input": ..., ...}
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
ap = argparse.ArgumentParser()
ap.add_argument("what", choices=["enc", "dec", "steppe"])
ap.add_argument("--size", type=int, default=512, help="enc: source tile px (square)")
ap.add_argument("--lat", type=int, default=64, help="dec: latent side in; steppe: source latent side")
ap.add_argument("--fp32", action="store_true")
ap.add_argument("--q8", action="store_true", help="steppe: int8 weight storage (per output channel), dequantised in graph")
ap.add_argument("--opset", type=int, default=17)
ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "models"))
ap.add_argument("--device", default="cpu", help="trace device (cuda breaks the exporter constant folding: cpu/cuda mix)")
ap.add_argument("--blocks-per-seg", type=int, default=1)
ap.add_argument("--dynamic", action="store_true", help="free spatial axes (one file for every tile size); the Steppe shift mask becomes the input `mask` (made in JS)")
ap.add_argument("--no-fold", action="store_true", help="skip torch constant folding (needed when tracing on cuda: the folder mixes cpu/cuda constants; ORT folds at session creation)")
o = ap.parse_args()

from steppe_common import *  # noqa: E402,F401

start_watchdog()
# the exporter loads the bytes into the `onnx` package only to add onnxscript functions (none here); that package
# is not installed (its protobuf is too old), so that step is skipped: the bytes are written as torch made them
from torch.onnx._internal.torchscript_exporter import onnx_proto_utils as _OPU  # noqa: E402
_OPU._add_onnxscript_fn = lambda proto, custom_opsets: proto
guard("start")
dev = torch.device(o.device if torch.cuda.is_available() else "cpu")
dt = torch.float32 if o.fp32 else torch.float16
prec = "fp32" if o.fp32 else ("q8" if o.q8 else "fp16")
os.makedirs(o.out, exist_ok=True)


# ---- ops the legacy exporter cannot export: replaced by the same maths ----
def rms_norm_fn(x, normalized_shape, weight=None, eps=None):
    eps = 1e-6 if eps is None else eps
    xf = x.float()
    y = (xf * torch.rsqrt(xf.pow(2).mean(-1, keepdim=True) + eps)).to(x.dtype)
    return y * weight if weight is not None else y


F.rms_norm = rms_norm_fn
FT.functional.rms_norm = rms_norm_fn


def rmsnorm_forward(self, x):
    return rms_norm_fn(x, self.normalized_shape, self.weight, self.eps)


nn.RMSNorm.forward = rmsnorm_forward


class Seg(nn.Module):
    def __init__(self, fn, mods):
        super().__init__()
        self.mods = nn.ModuleList(mods)
        self.fn = fn

    def forward(self, *a):
        return self.fn(*a)


SPATIAL = {"image": (2, 3), "latent": (2, 3), "source": (2, 3), "noise": (2, 3), "mask": (0,)}


def dyn_axes(names):
    out = {}
    for n in names:
        if n in SPATIAL:
            ax = SPATIAL[n]
        elif n.startswith("t") and n[1:].isdigit():
            ax = (1, 2)                       # Steppe tokens [1, H, W, D]
        elif n == "cond" or n == "hff":
            continue
        else:
            ax = (2, 3)                       # VAE activations [1, C, H, W]
        out[n] = {a: f"{n}_{a}" for a in ax}
    return out


def export(seg, args, in_names, out_names, path):
    t = time.time()
    with torch.no_grad():
        torch.onnx.export(seg, tuple(args), path, input_names=in_names, output_names=out_names, opset_version=o.opset,
                          do_constant_folding=not o.no_fold, dynamo=False,
                          dynamic_axes=dyn_axes(list(in_names) + list(out_names)) if o.dynamic else None)
    b = os.path.getsize(path)
    print(f"  {os.path.basename(path)}: {b / 2**20:.1f} MB ({time.time() - t:.1f} s)", flush=True)
    return b


def run_chain(name, segs, feeds):
    """segs: list of (fn, mods, in_names, out_names). Traces each with real tensors, records the chain."""
    man = {"name": name, "precision": prec, "segments": []}
    vals = dict(feeds)
    for i, (fn, mods, ins, outs) in enumerate(segs):
        seg = Seg(fn, mods).to(dev).eval()
        args = [vals[k] for k in ins]
        f = f"{name}.s{i:02d}.onnx"
        b = export(seg, args, ins, outs, os.path.join(o.out, f))
        with torch.no_grad():
            r = seg(*args)
        r = r if isinstance(r, tuple) else (r,)
        for k, v in zip(outs, r):
            vals[k] = v
        man["segments"].append({"file": f, "inputs": ins, "outputs": outs, "bytes": b,
                                "outShapes": {k: list(vals[k].shape) for k in outs}})
        guard(f"seg {i}")
    return man, vals


def cast_in(x):
    return x.to(dt)


if o.what in ("enc", "dec"):
    vae = load_vae().to(dev).to(dt)
    E, D = vae.encoder, vae.decoder
    mean = vae.bn.running_mean.float().view(1, 32, 2, 2).to(dev)
    std = torch.sqrt(vae.bn.running_var.float() + vae.bn_eps).view(1, 32, 2, 2).to(dev)

    def level_down(i):
        def fn(h):
            for b in E.down[i].block:
                h = b(h, None)
            if i != E.num_resolutions - 1:
                h = E.down[i].downsample(h)
            return h
        return fn

    if o.what == "enc":
        S = o.size
        name = f"enc{'' if o.dynamic else S}_{prec}"
        segs = []

        def e0(img):
            h = E.conv_in(cast_in(img * 2.0 - 1.0))
            return level_down(0)(h)
        segs.append((e0, [E.conv_in, E.down[0]], ["image"], ["h0"]))
        for i in range(1, E.num_resolutions):
            segs.append((level_down(i), [E.down[i]], [f"h{i - 1}"], [f"h{i}"]))

        def eout(h):
            h = E.mid.block_1(h, None)
            h = E.mid.attn_1(h)
            h = E.mid.block_2(h, None)
            h = E.conv_out(F.silu(E.norm_out(h)))
            z = vae.quant_conv(h)[:, :32].float()
            Hh, Ww = z.shape[2], z.shape[3]
            return (z - mean.repeat(1, 1, Hh // 2, Ww // 2)) / std.repeat(1, 1, Hh // 2, Ww // 2)
        n = E.num_resolutions
        segs.append((eout, [E.mid, E.norm_out, E.conv_out, vae.quant_conv], [f"h{n - 1}"], ["latent"]))
        feeds = {"image": torch.rand(1, 3, S, S, device=dev)}
    else:
        L = o.lat
        name = f"dec{'' if o.dynamic else L}_{prec}"
        segs = []

        def d0(lat):
            Hh, Ww = lat.shape[2], lat.shape[3]
            z = lat * std.repeat(1, 1, Hh // 2, Ww // 2) + mean.repeat(1, 1, Hh // 2, Ww // 2)
            h = D.conv_in(vae.post_quant_conv(cast_in(z)))
            h = D.mid.block_1(h, None)
            h = D.mid.attn_1(h)
            return D.mid.block_2(h, None)
        segs.append((d0, [vae.post_quant_conv, D.conv_in, D.mid], ["latent"], ["m"]))
        prev = "m"
        k = 0
        for i_level in reversed(range(D.num_resolutions)):
            up = D.up[i_level]
            # the two highest resolutions: one segment per resnet block (the big activations)
            fine = i_level <= 1
            groups = [[j] for j in range(len(up.block))] if fine else [list(range(len(up.block)))]
            for gi, g in enumerate(groups):
                last = gi == len(groups) - 1

                def fn(h, up=up, g=g, last=last, i_level=i_level):
                    for j in g:
                        h = up.block[j](h, None)
                        if len(up.attn) > 0:
                            h = up.attn[j](h)
                    if last and i_level != 0:
                        h = up.upsample(h)
                    if last and i_level == 0:
                        h = D.conv_out(F.silu(D.norm_out(h)))
                        h = ((h.float() + 1.0) * 0.5).clamp(0.0, 1.0)
                    return h
                outn = "image" if (last and i_level == 0) else f"u{k}"
                mods = [up] + ([D.norm_out, D.conv_out] if (last and i_level == 0) else [])
                segs.append((fn, mods, [prev], [outn]))
                prev = outn
                k += 1
        feeds = {"latent": torch.randn(1, 32, L, L, device=dev)}
    man, vals = run_chain(name, segs, feeds)
    man["input"], man["output"] = segs[0][2][0], segs[-1][3][0]
else:
    st = load_steppe(dtype=torch.float32 if (o.fp32 or o.q8) else dt).to(dev)
    if o.q8:
        # int8 weights per output row of every Linear / Conv with >= 64k weights; dequantised in the graph
        # (do_constant_folding would fold the Mul back, so the int8 tensor stays an initializer: Cast -> Mul)
        class Q8(nn.Module):
            def __init__(self, w):
                super().__init__()
                wf = w.float().flatten(1)
                s = wf.abs().amax(1).clamp_min(1e-8) / 127.0
                self.register_buffer("q", torch.round(wf / s[:, None]).clamp(-127, 127).to(torch.int8).view(w.shape))
                self.register_buffer("s", s.view(-1, *([1] * (w.dim() - 1))).to(dt))

            def forward(self):
                return self.q.to(dt) * self.s
        import torch.nn.utils.parametrize as P
        nq = 0
        for mod in list(st.modules()):
            if isinstance(mod, (nn.Linear, nn.Conv2d)) and mod.weight.numel() >= 65536:
                w = mod.weight.data
                q = Q8(w).to(dev)
                del mod.weight
                mod.register_module("wq", q)
                cls = mod.__class__

                def fwd(x, mod=mod, cls=cls):
                    w = mod.wq()
                    if cls is nn.Linear:
                        return F.linear(x, w, None if mod.bias is None else mod.bias)
                    return mod._conv_forward(x, w, mod.bias)
                mod.forward = fwd
                nq += 1
        print("q8 layers", nq)
    st = st.to(dt)
    h = o.lat
    H = 2 * h
    name = f"steppe{'' if o.dynamic else h}_{prec}"
    dim = st.config.width

    def s_in(source, noise, hff):
        sig = torch.ones_like(hff)
        guidance = torch.ones_like(hff)
        mask = torch.ones_like(hff, dtype=torch.bool)
        cond = st.conditioning(sig, hff, mask, guidance)
        src = cast_in(source)
        stacked = torch.cat([cast_in(noise), F.interpolate(src, scale_factor=2, mode="bilinear", align_corners=False)], 1)
        feats = st.input_conv(stacked) + st.source_encoder(src)
        return feats.permute(0, 2, 3, 1).contiguous(), cond

    segs = [(s_in, [st.conditioning, st.input_conv, st.source_encoder], ["source", "noise", "hff"], ["t0", "cond"])]
    shift_mask = FT.shifted_window_mask(H, H, FT.WINDOW_SIZE // 2, dev)
    nb = len(st.blocks)
    bps = o.blocks_per_seg
    k = 0
    for b0 in range(0, nb, bps):
        bl = list(st.blocks[b0:b0 + bps])

        if o.dynamic:
            def fn(t, cond, mask, bl=bl):
                for b in bl:
                    t = b(t, cond, mask)
                return t
            segs.append((fn, bl, [f"t{k}", "cond", "mask"], [f"t{k + 1}"]))
        else:
            def fn(t, cond, bl=bl):
                for b in bl:
                    t = b(t, cond, shift_mask)
                return t
            segs.append((fn, bl, [f"t{k}", "cond"], [f"t{k + 1}"]))
        k += 1
    scale = torch.tensor(st.config.residual_std, dtype=torch.float32, device=dev).view(1, 32, 1, 1)

    def s_out(t, cond, source, noise):
        sh, sc = st.output_modulation(cond)[:, None, None, :].chunk(2, dim=-1)
        v = st.output(st.output_norm(t) * (1 + sc) + sh).permute(0, 3, 1, 2)     # [1, 32, H, W]
        residual = noise - v.float()
        base = F.interpolate(source, scale_factor=2, mode="bilinear", align_corners=False)
        return base + scale * residual
    segs.append((s_out, [st.output_modulation, st.output_norm, st.output], [f"t{k}", "cond", "source", "noise"], ["latent"]))
    feeds = {"source": torch.randn(1, 32, h, h, device=dev), "noise": torch.randn(1, 32, H, H, device=dev),
             "hff": torch.tensor([0.9], device=dev), "mask": shift_mask}
    man, vals = run_chain(name, segs, feeds)
    man["input"], man["output"] = "source", "latent"

man["total_bytes"] = sum(s["bytes"] for s in man["segments"])
with open(os.path.join(o.out, f"{name}.json"), "w") as f:
    json.dump(man, f, indent=1)
print(f"{name}: {len(man['segments'])} segments, {man['total_bytes'] / 2**20:.1f} MB")
