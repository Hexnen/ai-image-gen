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

## Models made locally and served by the Foundry server (cutout, upscale)

Not shipped with the module and never downloaded from the internet at run time. The owner exports them once
(`tools/export-toonout-onnx.py` + `tools/split-onnx.py`); the GM's browser loads them from the Foundry server through the
moinen-assets loader (manifest `assets.json`, sha256 per file and chunk).

| Model | Source | Licence | Note |
|---|---|---|---|
| ToonOut (BiRefNet Swin-L fine-tuned on anime / comic art) | weights `joelseytre/toonout` (Hugging Face); BiRefNet code `ZhengPeng7/BiRefNet` | MIT (weights and code); the fine-tune data set is CC BY 4.0 | split ONNX export, asset `toonout` in `assets.json` |
| Steppe (FLUX.2 VAE encoder + `steppe_flux_2_200M_1step` + VAE decoder; upscale engine "steppe", P21) | our own split fp16 ONNX export (`dev/upscale/steppe-browser/export_onnx.py --dynamic`) of the owner's local `steppe_flux_2_200M_1step.safetensors` and `flux2-vae.safetensors`, architecture code from ComfyUI-Steppe (github.com/TensorForger/ComfyUI-Steppe, commit `0267ec1`, MIT) | Steppe weights: **not recorded** (TensorForger, Hugging Face; the weights' own licence was not checked); `flux2-vae`: Apache-2.0 (per the Steppe NOTICE) | asset `steppe` in `assets.json`, served from `Data/ai-image-gen/_models/steppe`; nothing downloaded |

