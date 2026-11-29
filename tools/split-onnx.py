"""Cut an ONNX graph into a chain of segments the browser runs one at a time (the ToonOut cutout, cutout/toonout.mjs).

Why: ONNX Runtime Web (WebGPU) keeps every buffer a run allocates until the run ends, so one run of the whole ToonOut
graph at 1024x1024 held ~6 GB of an 8 GB card (measured 2026-11-29 on lane 20; PyTorch's live peak is ~3.2 GB). On a
card that also draws Foundry's canvas that ends in "device lost" / a crashed GPU process (the page reloads). Each
segment is a small graph run on its own, so the GPU memory one run can hold is bounded by --budget. Same weights, same
maths, same input size: the chain's mask equals the whole graph's (checked here with onnxruntime on the CPU).

The big weights are not copied into the segments: they go once into <stem>.weights.bin and each segment takes the ones
it needs as inputs (a weight used by two segments, like the backbone that runs at two scales, is stored once). Small
initializers and Constant nodes stay inside the segments that use them.

Nothing is downloaded. Needs `onnx` (pass --shim DIR when the interpreter lacks it, as for export-toonout-onnx.py) and
`onnxruntime` for the check.

Usage:  python -I tools/split-onnx.py <model.onnx> <out_dir> [--budget 512] [--min-weight 1024] [--shim DIR] [--no-check]
Writes <out_dir>/<stem>.sNN.onnx, <stem>.weights.bin and <stem>.segments.json:
  {"input", "output", "size", "weights": {"file", "bytes", "tensors": {name: [dtype, dims, offset, nbytes]}},
   "segments": [{"file", "bytes", "inputs", "weights", "outputs", "sumMB"}], "lastUse": {tensor: segment index}}
"""
import argparse
import json
import os
import sys

ap = argparse.ArgumentParser()
ap.add_argument("model")
ap.add_argument("out_dir")
ap.add_argument("--budget", type=float, default=512.0, help="MB of tensors one segment may produce (sum of outputs; 512 = 151 segments for ToonOut, ~2 GB GPU peak)")
ap.add_argument("--min-weight", type=int, default=1024, help="initializers with at least this many elements go to the weight file")
ap.add_argument("--shim", default=None)
ap.add_argument("--no-check", action="store_true")
o = ap.parse_args()
if o.shim:
    sys.path.insert(0, o.shim)
    os.environ.setdefault("PROTOCOL_BUFFERS_PYTHON_IMPLEMENTATION", "python")

import numpy as np  # noqa: E402
import onnx  # noqa: E402
from onnx import helper, numpy_helper, shape_inference  # noqa: E402

TP = onnx.TensorProto
BYTES = {TP.FLOAT: 4, TP.FLOAT16: 2, TP.INT64: 8, TP.INT32: 4, TP.BOOL: 1, TP.DOUBLE: 8, TP.UINT8: 1, TP.INT8: 1}
JS_TYPE = {TP.FLOAT: "float32", TP.FLOAT16: "float16", TP.INT64: "int64", TP.INT32: "int32", TP.BOOL: "bool",
           TP.UINT8: "uint8", TP.INT8: "int8"}


def main():
    m = shape_inference.infer_shapes(onnx.load(o.model))
    g = m.graph
    inits = {t.name: t for t in g.initializer}
    infos = {v.name: v for v in list(g.value_info) + list(g.input) + list(g.output)}
    graph_inputs = [i.name for i in g.input if i.name not in inits]
    graph_outputs = [x.name for x in g.output]
    big = {n for n, t in inits.items() if int(np.prod(t.dims)) >= o.min_weight}

    node_bytes = measured_node_bytes(o.model)

    def produced(n):
        """Bytes a node produces: measured by onnxruntime (profile) when known, else from the inferred shapes."""
        b = node_bytes.get(n.name)
        return b if b is not None else sum(size_of(x) for x in n.output)

    def size_of(name):
        v = infos.get(name)
        if v is None:
            return 0
        t = v.type.tensor_type
        dims = [d.dim_value for d in t.shape.dim]
        if not dims or not all(dims):
            return 0
        return int(np.prod(dims)) * BYTES.get(t.elem_type, 4)

    # weight-derived nodes (Constant, and anything computed only from initializers / constants, like the Cast of a
    # float16-stored weight) are copied into every segment that uses them, never passed between segments
    derived = {}
    for n in g.node:
        if n.op_type == "Constant" or all((not x) or x in inits or x in derived for x in n.input):
            for y in n.output:
                derived[y] = n
    compute = [n for n in g.node if n.output[0] not in derived]

    def pull(x, into, seen):
        """Weight-derived nodes needed for tensor x (in order), recorded into `into`."""
        if not x or x in seen or x not in derived:
            return
        seen.add(x)
        n = derived[x]
        for y in n.input:
            pull(y, into, seen)
        if n not in into:
            into.append(n)

    # greedy cut in graph order (topologically sorted) by the bytes a segment's nodes produce, weight casts included
    budget = o.budget * 2**20
    segs, cur, acc, seen = [], [], 0, set()
    for n in compute:
        extra = []
        tmp_seen = set(seen)
        for x in n.input:
            pull(x, extra, tmp_seen)
        b = produced(n) + sum(produced(e) for e in extra)
        if cur and acc + b > budget:
            segs.append(cur)
            cur, acc, seen = [], 0, set()
            extra, tmp_seen = [], set()
            for x in n.input:
                pull(x, extra, tmp_seen)
            b = produced(n) + sum(produced(e) for e in extra)
        seen = tmp_seen
        cur.append(n)
        acc += b
    if cur:
        segs.append(cur)

    produced_in = {x: i for i, s in enumerate(segs) for n in s for x in n.output}
    last_use = {}
    for i, s in enumerate(segs):
        for n in s:
            for x in n.input:
                if x and x not in inits and x not in derived:
                    last_use[x] = i
    for x in graph_outputs:
        last_use[x] = len(segs)

    stem = os.path.splitext(os.path.basename(o.model))[0]
    os.makedirs(o.out_dir, exist_ok=True)

    # the weight file: every big initializer once, 64-byte aligned (typed-array views in the browser)
    wfile = f"{stem}.weights.bin"
    tensors, off = {}, 0
    with open(os.path.join(o.out_dir, wfile), "wb") as fh:
        for name in [t.name for t in g.initializer if t.name in big]:
            t = inits[name]
            assert t.data_type in JS_TYPE, f"weight {name}: unsupported type {t.data_type}"
            raw = numpy_helper.to_array(t).tobytes()
            pad = (-off) % 64
            fh.write(b"\0" * pad)
            off += pad
            tensors[name] = [JS_TYPE[t.data_type], list(t.dims), off, len(raw)]
            fh.write(raw)
            off += len(raw)
    manifest = {"input": graph_inputs[0], "output": graph_outputs[0],
                "weights": {"file": wfile, "bytes": off, "tensors": tensors}, "segments": [], "lastUse": {}}

    for i, s in enumerate(segs):
        inside = {x for n in s for x in n.output}
        w_nodes, w_seen = [], set()
        for n in s:
            for x in n.input:
                pull(x, w_nodes, w_seen)
        inside |= {y for n in w_nodes for y in n.output}
        ins, w_ins, small = [], [], []
        for n in w_nodes + s:
            for x in n.input:
                if not x or x in inside or x in ins or x in w_ins or any(t.name == x for t in small):
                    continue
                if x in big:
                    w_ins.append(x)
                elif x in inits:
                    small.append(inits[x])
                else:
                    ins.append(x)
        order = [y for n in s for y in n.output]
        outs = [x for x in order if last_use.get(x, -1) > i]
        w_infos = [helper.make_tensor_value_info(x, inits[x].data_type, list(inits[x].dims)) for x in w_ins]
        sub = helper.make_graph(
            w_nodes + s, f"{stem}_s{i:02d}", [infos[x] for x in ins] + w_infos, [infos[x] for x in outs], small,
            value_info=[infos[x] for x in order if x in infos and x not in outs])
        sm = helper.make_model(sub, opset_imports=m.opset_import, producer_name="split-onnx")
        sm.ir_version = m.ir_version
        f = f"{stem}.s{i:02d}.onnx"
        p = os.path.join(o.out_dir, f)
        onnx.save(sm, p)
        onnx.checker.check_model(p)
        sum_mb = (sum(produced(n) for n in s) + sum(produced(n) for n in w_nodes)) / 2**20
        manifest["segments"].append({"file": f, "bytes": os.path.getsize(p), "inputs": ins, "weights": w_ins,
                                     "outputs": outs, "sumMB": round(sum_mb, 1)})
        print(f"{f}: {len(s)} nodes, {len(ins)} in, {len(w_ins)} weights, {len(outs)} out, {sum_mb:.0f} MB produced, "
              f"{os.path.getsize(p) / 2**20:.2f} MB file", flush=True)
    manifest["lastUse"] = {x: i for x, i in last_use.items() if x in produced_in or x in graph_inputs}
    mp = os.path.join(o.out_dir, f"{stem}.segments.json")
    with open(mp, "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=1)
    total = off + sum(s["bytes"] for s in manifest["segments"])
    print(f"{len(segs)} segments, weights {off / 2**20:.1f} MB, all files {total / 2**20:.1f} MB -> {mp}", flush=True)
    if not o.no_check:
        check(manifest)


def measured_node_bytes(path):
    """Bytes each node outputs in one CPU run of the whole graph (onnxruntime's profile "output_size"). The inferred
    shapes miss many tensors of this graph (reshapes of computed shapes, the deformable convolution taps), which would
    let a segment exceed the budget unnoticed."""
    import glob
    import onnxruntime as ort
    so = ort.SessionOptions()
    so.enable_profiling = True
    so.profile_file_prefix = os.path.join(o.out_dir, "_profile")
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_DISABLE_ALL   # keep the graph's own node names
    os.makedirs(o.out_dir, exist_ok=True)
    sess = ort.InferenceSession(path, so, providers=["CPUExecutionProvider"])
    i0 = sess.get_inputs()[0]
    sess.run(None, {i0.name: np.zeros(i0.shape, dtype=np.float32)})
    prof = sess.end_profiling()
    del sess
    with open(prof, encoding="utf-8") as fh:
        events = json.load(fh)
    for f in glob.glob(os.path.join(o.out_dir, "_profile*.json")):
        os.remove(f)
    out = {}
    for e in events:
        if e.get("cat") == "Node" and e.get("name", "").endswith("_kernel_time"):
            a = e.get("args", {})
            if "output_size" in a:
                out[e["name"][: -len("_kernel_time")]] = int(a["output_size"])
    print(f"measured the output size of {len(out)} nodes", flush=True)
    return out


def check(manifest):
    import onnxruntime as ort
    rng = np.random.default_rng(0)
    whole = ort.InferenceSession(o.model, providers=["CPUExecutionProvider"])
    i0 = whole.get_inputs()[0]
    x = (rng.random(i0.shape, dtype=np.float32) * 4 - 2).astype(np.float32)
    ref = whole.run(None, {i0.name: x})[0]
    del whole
    blob = np.fromfile(os.path.join(o.out_dir, manifest["weights"]["file"]), dtype=np.uint8)
    npt = {"float32": np.float32, "float16": np.float16, "int64": np.int64, "int32": np.int32, "bool": np.bool_,
           "uint8": np.uint8, "int8": np.int8}
    W = {k: blob[off:off + nb].view(npt[t]).reshape(dims) for k, (t, dims, off, nb) in manifest["weights"]["tensors"].items()}
    env = {manifest["input"]: x}
    for i, s in enumerate(manifest["segments"]):
        sess = ort.InferenceSession(os.path.join(o.out_dir, s["file"]), providers=["CPUExecutionProvider"])
        feeds = {k: env[k] for k in s["inputs"]} | {k: W[k] for k in s["weights"]}
        env.update(zip(s["outputs"], sess.run(s["outputs"], feeds)))
        for k in [k for k, last in manifest["lastUse"].items() if last == i and k in env]:
            del env[k]
    err = float(np.abs(env[manifest["output"]] - ref).max())
    print(f"chain vs whole graph: max abs {err:.3g}", flush=True)
    assert err < 1e-4, "segments differ from the whole graph"


main()
