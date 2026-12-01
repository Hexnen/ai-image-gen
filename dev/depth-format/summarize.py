"""Summary tables from out/results.json (measure.mjs) -> out/summary.md"""
import json, os
H = os.path.dirname(os.path.abspath(__file__))
R = json.load(open(os.path.join(H, "out", "results.json")))
kb = lambda n: f"{n/1024:.0f}"
T = sum(r["today"] for r in R)
L = [f"# Depth format: {len(R)} real maps, today total {kb(T)} KiB\n",
     "Errors at runtime = module pipeline (prepareDepth -> conditionDepth) vs today's 16-bit file. px = depth error x strength x 0.06 x short side (1024 px).",
     "interior = pixels >3 px away from any depth jump >0.01 (where banding lives); any-pixel max is dominated by single edge pixels whose dilate/threshold decision flips.\n",
     "| variant | total KiB | vs today | err16 max / mean | portrait interior max px @0.5 / @1.0 | portrait mean px @0.5 | share of px err>0.002 | portrait p99.9 depth err | any-pixel max px @0.5 | full-res interior max px @0.5 / @1.0 |",
     "|---|---|---|---|---|---|---|---|---|---|"]
for name in [v["name"] for v in R[0]["variants"]]:
    vs = [next(v for v in r["variants"] if v["name"] == name) for r in R]
    S = sum(v["size"] for v in vs)
    mx = lambda f: max(f(v) for v in vs)
    mean = lambda f: sum(f(v) for v in vs) / len(vs)
    P = lambda v: v["runtime"]["portrait"]; F = lambda v: v["runtime"]["full"]
    L.append(f"| {name} | {kb(S)} | {100*(S/T-1):+.1f}% | {mx(lambda v: v['err16']['max'])} / {mean(lambda v: v['err16']['mean']):.1f} | "
             f"{mx(lambda v: P(v)['px']['0.5']['interiorMax']):.3f} / {mx(lambda v: P(v)['px']['1']['interiorMax']):.3f} | {mean(lambda v: P(v)['px']['0.5']['mean']):.4f} | "
             f"{100*mx(lambda v: P(v)['shareOver002']):.3f}% | {mx(lambda v: P(v)['p999']):.2e} | {mx(lambda v: P(v)['px']['0.5']['max']):.2f} | "
             f"{mx(lambda v: F(v)['px']['0.5']['interiorMax']):.3f} / {mx(lambda v: F(v)['px']['1']['interiorMax']):.3f} |")
L.append(f"\n8-bit with the loader's de-quantize turned OFF (portrait path): interior max px @0.5 = {max(r['raw8NoDequant']['interiorPx05'] for r in R):.3f}, any-pixel max {max(r['raw8NoDequant']['px05'] for r in R):.2f} px.")
L.append(f"RG16 (8-bit RGB, R=hi G=lo, encodeDepthRG16 without mask): {kb(sum(r['rg16'] for r in R))} KiB.\n")
L.append("## Per map (KiB, replicate quantizer, Paeth, CompressionStream)\n\n| map | WxH | levels used | today | 14 | 13 | 12 | 11 | 10 | 8 in png16 | 8-bit grey PNG |\n|---|---|---|---|---|---|---|---|---|---|---|")
for r in R:
    s = lambda b: kb(next(v for v in r["variants"] if v["bits"] == b and v["kind"] == "replicate")["size"])
    g = kb(next(v for v in r["variants"] if v["kind"] == "gray8")["size"])
    nm = r["file"].split("-mx")[0] + "." + r["file"].split(".")[-2].replace("_depth", "")
    L.append(f"| {nm} | {r['w']}x{r['h']} | {r['distinctLevels']} | {kb(r['today'])} | {s(14)} | {s(13)} | {s(12)} | {s(11)} | {s(10)} | {s(8)} | {g} |")
L.append("\n## PNG filter / deflate level (totals KiB; CompressionStream = what the browser can do; node zlib 9 = NOT available to CompressionStream)\n\n| option | 16-bit | 12-bit replicate | 12-bit zero-low |\n|---|---|---|---|")
for k in R[0]["filters"]["16"]:
    L.append(f"| {k} | " + " | ".join(kb(sum(r["filters"][q][k] for r in R)) for q in ["16", "12", "12z"]) + " |")
open(os.path.join(H, "out", "summary.md"), "w").write("\n".join(L) + "\n")
print("\n".join(L))
