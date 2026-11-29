"""Export the local ToonOut weights (BiRefNet Swin-L fine-tuned on anime / comic art) to ONNX for the browser cutout.

Nothing is downloaded. torchvision's deform_conv2d has no ONNX export, so DeformableConv2d is replaced by an exact
pure-torch version (bilinear sampling with grid_sample per kernel tap, modulated, then one matmul); it is checked
against torchvision before the export.

The graph: input "input_image" float32 [1,3,1024,1024] (ImageNet-normalised RGB), output "output_image" float32
[1,1,1024,1024] = the alpha mask 0..1 (sigmoid already applied). --fp16: the weights are STORED as float16 (half the
file) and cast to float32 when the session loads; the maths stays float32, so no shader-f16 is needed and the result
matches the float32 export (a true half-precision graph cannot be traced by the legacy exporter).

Usage:  python -I tools/export-toonout-onnx.py <out.onnx> [--fp16] [--models DIR] [--shim DIR] [--opset 17]
Then cut it for the browser (bounded GPU memory per run; the browser loads only the cut files):
        python -I tools/split-onnx.py <out.onnx> <dir> --budget 512 [--shim DIR]
  --shim DIR  a folder put first on sys.path, holding the `onnx` package (and a protobuf new enough for it) when the
              interpreter running torch does not have them installed.
"""
import argparse
import os
import re
import sys

ap = argparse.ArgumentParser()
ap.add_argument("out")
ap.add_argument("--fp16", action="store_true")
ap.add_argument("--models", default=os.path.join(os.path.expanduser("~"), ".cache", "birefnet-test"))
ap.add_argument("--shim", default=None)
ap.add_argument("--opset", type=int, default=17)
o = ap.parse_args()
if o.shim:
    sys.path.insert(0, o.shim)
    os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

import torch  # noqa: E402
import torch.nn.functional as F  # noqa: E402

sys.path.insert(0, os.path.join(o.models, "code"))
import birefnet as B  # noqa: E402
from BiRefNet_config import BiRefNetConfig  # noqa: E402


def deform_conv2d_torch(x, offset, weight, bias, stride, padding, mask):
    """Same maths as torchvision.ops.deform_conv2d (dilation 1, one offset group), exportable."""
    n, c, h, w = x.shape
    oc, _, kh, kw = weight.shape
    sh, sw = stride if isinstance(stride, tuple) else (stride, stride)
    ph, pw = padding if isinstance(padding, tuple) else (padding, padding)
    ho, wo = offset.shape[2], offset.shape[3]
    ys = (torch.arange(ho, device=x.device, dtype=x.dtype) * sh - ph).view(1, ho, 1)
    xs = (torch.arange(wo, device=x.device, dtype=x.dtype) * sw - pw).view(1, 1, wo)
    # accumulated tap by tap (no stack / concat of kh*kw inputs: a 49-input Concat would need more WebGPU storage
    # buffers per shader than adapters allow, the "17 storage buffers" failure of BiRefNet lite)
    out = None
    for i in range(kh):
        for j in range(kw):
            k = i * kw + j
            py = ys + i + offset[:, 2 * k]          # torchvision: offsets are (dy, dx) per tap
            px = xs + j + offset[:, 2 * k + 1]
            grid = torch.stack(((px * 2 + 1) / w - 1, (py * 2 + 1) / h - 1), dim=-1)
            s = F.grid_sample(x, grid, mode="bilinear", padding_mode="zeros", align_corners=False) * mask[:, k:k + 1]
            t = torch.matmul(weight[:, :, i, j], s.reshape(n, c, ho * wo))
            out = t if out is None else out + t
    out = out.reshape(n, oc, ho, wo)
    return out if bias is None else out + bias.view(1, -1, 1, 1)


def patched_forward(self, x):
    offset = self.offset_conv(x)
    modulator = 2. * torch.sigmoid(self.modulator_conv(x))
    return deform_conv2d_torch(x, offset, self.regular_conv.weight, self.regular_conv.bias, self.stride, self.padding, modulator)


def check_deform():
    from torchvision.ops import deform_conv2d
    g = torch.Generator().manual_seed(0)
    x = torch.randn(1, 8, 20, 24, generator=g)
    for k, s, p in ((3, 1, 1), (1, 1, 0), (7, 1, 3)):
        off = torch.randn(1, 2 * k * k, 20, 24, generator=g) * 3
        m = torch.rand(1, k * k, 20, 24, generator=g) * 2
        wt = torch.randn(5, 8, k, k, generator=g)
        b = torch.randn(5, generator=g)
        ref = deform_conv2d(x, off, wt, b, stride=s, padding=p, mask=m)
        got = deform_conv2d_torch(x, off, wt, b, s, p, m)
        err = (ref - got).abs().max().item()
        assert err < 1e-3, f"deform mismatch k={k}: {err}"
    print("deform_conv2d replacement matches torchvision", flush=True)


class Wrapped(torch.nn.Module):
    def __init__(self, net):
        super().__init__()
        self.net = net

    def forward(self, x):
        return torch.sigmoid(self.net(x)[-1])


def weights_to_fp16(path, min_elems=1024):
    """Store big float32 initializers as float16 + a Cast back to float32 at the top of the graph."""
    import numpy as np
    import onnx
    from onnx import helper, numpy_helper, TensorProto
    m = onnx.load(path)
    g = m.graph
    keep, casts = [], []
    for t in g.initializer:
        if t.data_type == TensorProto.FLOAT and int(np.prod(t.dims)) >= min_elems:
            a = numpy_helper.to_array(t).astype(np.float16)
            keep.append(numpy_helper.from_array(a, t.name + "__fp16"))
            casts.append(helper.make_node("Cast", [t.name + "__fp16"], [t.name], to=TensorProto.FLOAT, name=t.name + "__cast"))
        else:
            keep.append(t)
    del g.initializer[:]
    g.initializer.extend(keep)
    nodes = casts + list(g.node)
    del g.node[:]
    g.node.extend(nodes)
    onnx.save(m, path)
    return len(casts)


def main():
    check_deform()
    B.DeformableConv2d.forward = patched_forward
    net = B.BiRefNet(BiRefNetConfig(bb_pretrained=False))
    sd = torch.load(os.path.join(o.models, "toonout", "birefnet_finetuned_toonout.pth"), map_location="cpu", weights_only=True)
    if isinstance(sd, dict) and "state_dict" in sd:
        sd = sd["state_dict"]
    sd = {re.sub(r"squeeze_(\d+)", r"squeeze_module.\1", k.replace("module.", "").replace("_orig_mod.", "")): v for k, v in sd.items()}
    missing, _ = net.load_state_dict(sd, strict=False)
    assert not missing, f"{len(missing)} missing keys"
    dev = "cuda" if torch.cuda.is_available() else "cpu"
    net = net.to(dev).eval()
    model = Wrapped(net).eval()
    x = torch.zeros(1, 3, 1024, 1024, device=dev)
    with torch.no_grad():
        torch.onnx.export(model, x, o.out, dynamo=False, opset_version=o.opset, input_names=["input_image"],
                          output_names=["output_image"], do_constant_folding=True)
    if o.fp16:
        print(f"{weights_to_fp16(o.out)} weights stored as float16", flush=True)
    print(f"wrote {o.out} ({os.path.getsize(o.out) / 2**20:.1f} MB)", flush=True)


main()
