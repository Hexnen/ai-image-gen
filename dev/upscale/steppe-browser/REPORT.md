# Steppe in the browser (P21): result 2026-12-02

**Status: done.** Steppe runs in the browser (ONNX Runtime Web, WebGPU, fp16) and is ai-gen's only Steppe engine. The ComfyUI engine is removed. The first attempt (2026-12-01) was blocked by low RAM; this rerun finished all steps. Live results and the decisions (D250–D256) are in `../upscale-notes.md`, section P21.

## Machine
- RTX 3070 Ti 8 GB, Chrome 158.
- WebGPU limits: shader-f16 yes, maxBufferSize 2 GB, 16 storage buffers per shader stage.

## Model
- One export with dynamic axes, about 530 MB fp16 (VAE encoder + Steppe + VAE decoder).
- Served from the public HF repo `moinen/steppe-flux2-onnx-web` (pinned commit e185bfa1, MIT + Apache-2.0, D280-D282) and cached in the browser. The copy in `ai-image-gen/_models/steppe` is no longer used by the loader.
- The shift mask is an input computed in JS.

## Tile
- The model tile is 512 px of output.
- ×2 reads 256 px of source in one pass.
- ×3 and ×4 read 128 px in two passes.
- A decoder at latent 128 needed 6.5 GB of VRAM, so it was rejected.

## Speed and VRAM
Warm time per tile. The ComfyUI times are for the old 1024 px pipeline.

| case | tiles | per tile | run | peak VRAM | ComfyUI |
|---|---|---|---|---|---|
| portrait ×2 | 40 | 0.76 s | 30 s warm / 45 s cold | 1.71 GB | 15.0 s, ~2.8 GB |
| map 1080 ×2 | 45 | 0.71 s | 31 s / 48 s | 2.05 GB | 33.2 s, ~3.4 GB |
| portrait ×4 | 135 | 0.82 s | 153 s | 1.71 GB | 55.9 s |
| map ×4 | 170 | 0.81 s | 192 s | 1.77 GB | 84.7 s |

## Quality against ComfyUI
Same tiles, same seeds, hff 0.9.

| case | PSNR | SSIM | p99 abs diff |
|---|---|---|---|
| portrait ×2 | 49.14 | 0.9965 | 2 |
| portrait ×4 | 47.78 | 0.9958 | 3 |
| map ×2 | 48.5 | 0.9976 | 2 |
| map ×4 | 47.34 | 0.997 | 3 |

- Crops (Lanczos | ComfyUI | browser): `results/crops_*.png`.
- Numbers: `results/compare_*.json` and `results/bench-*.json`.

## Live on lane 20
`../steppe-live.mjs` checks L0–L4 all pass. Screenshots are in `../steppe-live-p21/`.

## Not verified
- Quality against the old 1024 px ComfyUI output (only same-tile comparisons were made).
- Frame rate on a visible GM screen.
- Non-NVIDIA or integrated GPUs, and browsers other than Chrome.
- Downloading the model from a remote source.
- The Steppe weights' licence.
