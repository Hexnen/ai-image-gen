"""Dump torch.randn for a few (seed, n) pairs as float32 .bin files; check_randn.mjs compares the JS port."""
import os, sys, torch
out = os.path.join(os.path.dirname(os.path.abspath(__file__)), "results", "randn")
os.makedirs(out, exist_ok=True)
for seed, shape in [(0, (1, 32, 128, 128)), (1, (1, 32, 256, 256)), (7, (1, 32, 37, 21)), (123456789, (5, 7))]:
    g = torch.Generator().manual_seed(seed)
    x = torch.randn(shape, generator=g)
    n = x.numel()
    x.numpy().astype("float32").tofile(os.path.join(out, f"randn_{seed}_{n}.bin"))
    print(seed, n, float(x.flatten()[0]), float(x.flatten()[-1]))
print(torch.backends.cpu.get_cpu_capability())
