# Third-party code and models

## Vendored code (in this module)

| What | Version | Licence | Where |
|---|---|---|---|
| `@huggingface/transformers` (transformers.js) | 4.3.2 | Apache-2.0 (`vendor/transformers/LICENSE`) | `vendor/transformers/transformers.min.js` |
| `onnxruntime-web` (ONNX Runtime Web, WASM + bundled JS) | 1.31.0-dev.20260914-8d85527a0 | MIT, Microsoft Corporation (`vendor/transformers/LICENSE-onnxruntime.txt`) | `vendor/transformers/ort-wasm-simd-threaded.asyncify.*` |

Details and hashes: `vendor/transformers/VENDOR.md`.

## Models downloaded at run time ("Dodaj głębię", browser engine)

Not shipped with the module. The GM's browser downloads them from huggingface.co on first use, after a confirmation,
and keeps them in its cache (Cache Storage `transformers-cache`).

| Model | Repository | Licence | Note |
|---|---|---|---|
| Depth Anything V2 Large | `onnx-community/depth-anything-v2-large` | CC BY-NC 4.0 | non-commercial; fine for this private module |
| Depth Anything V2 Small | `onnx-community/depth-anything-v2-small` | Apache-2.0 | fallback without WebGPU |
| BiRefNet lite (figure mask) | `onnx-community/BiRefNet_lite-ONNX` (`onnx-community/BiRefNet_lite` redirects there) | MIT | optional |
| Depth Anything 3 Mono-Large (ONNX export) | `Jens-Duttke/Depth-Anything-3-MONO-ONNX` (files `da-v3-mono-large_*_opset21_optimized.onnx`) | Apache-2.0 | experimental; licence as recorded in `scripts/depth-settings.mjs` |

Licence sources: the model cards (cardData.license on the Hugging Face API, checked 2026-11-18) and
`dev/depth-model-research.md`.

## Models made locally and served by the Foundry server (cutout)

Not shipped with the module and never downloaded from the internet at run time. The owner exports them once
(`tools/export-toonout-onnx.py` + `tools/split-onnx.py`); the GM's browser loads them from the Foundry server through the
moinen-assets loader (manifest `assets.json`, sha256 per file and chunk).

| Model | Source | Licence | Note |
|---|---|---|---|
| ToonOut (BiRefNet Swin-L fine-tuned on anime / comic art) | weights `joelseytre/toonout` (Hugging Face); BiRefNet code `ZhengPeng7/BiRefNet` | MIT (weights and code); the fine-tune data set is CC BY 4.0 | split ONNX export, asset `toonout` in `assets.json` |

## Local services (owner's PC, installed by hand, never downloaded by this module)

| What | Source | Licence | Note |
|---|---|---|---|
| ComfyUI-Steppe (custom node) | github.com/TensorForger/ComfyUI-Steppe, commit `0267ec1` | MIT (code) | upscale engine "steppe"; the node itself may fetch missing models from Hugging Face |
| `steppe_flux_2_200M_1step.safetensors` | Hugging Face, TensorForger | **not recorded** (the node's code is MIT; the weights' own licence was not checked) | `ComfyUI/models/latent_upscale_models` |
| `flux2-vae.safetensors` | Hugging Face, Black Forest Labs | Apache-2.0 (per the Steppe NOTICE) | `ComfyUI/models/vae` |
| `depth_anything_3_mono_large.safetensors` | `depth-anything/DA3MONO-LARGE` | Apache-2.0 | `ComfyUI/models/geometry_estimation`; depth engine "comfyui" (not built yet) |
