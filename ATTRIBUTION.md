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

## Our own exports (cutout, upscale), loaded from our public Hugging Face repos

Not shipped with the module. The owner exported them once (`tools/export-toonout-onnx.py` + `tools/split-onnx.py`;
`dev/upscale/steppe-browser/export_onnx.py --dynamic`) and published them unchanged on Hugging Face; the GM's browser
downloads them from there on first use, after a confirmation with the size, pinned to a commit, through the moinen-assets
loader (manifest `assets.json`, sha256 per file and chunk), and keeps them in its Cache Storage.

| Model | Source | Licence | Note |
|---|---|---|---|
| ToonOut (BiRefNet Swin-L fine-tuned on anime / comic art) | weights `joelseytre/toonout` (Hugging Face); BiRefNet code `ZhengPeng7/BiRefNet` | MIT (weights and code); the fine-tune data set is CC BY 4.0 | split ONNX export, asset `toonout` in `assets.json`, from the public repo `moinen/toonout-onnx` |
| Steppe (FLUX.2 VAE encoder + `steppe_flux_2_200M_1step` + VAE decoder; upscale engine "steppe", P21) | our own split fp16 ONNX export (`dev/upscale/steppe-browser/export_onnx.py --dynamic`) of the owner's local `steppe_flux_2_200M_1step.safetensors` and `flux2-vae.safetensors`, architecture code from ComfyUI-Steppe (github.com/TensorForger/ComfyUI-Steppe, commit `0267ec1`, MIT) | Steppe weights (`TensorForger/Steppe-Flux.2`, file sha256 equal to the HF original): MIT, Copyright (c) 2026 TensorForger; FLUX.2 VAE: Apache-2.0, Copyright (c) 2025 Black Forest Labs (github.com/black-forest-labs/flux2, section "FLUX.2 autoencoder"; separate from the FLUX.2 [dev] non-commercial licence); checked 2026-12-02 (D280) | asset `steppe` in `assets.json`, from the public repo `moinen/steppe-flux2-onnx-web` (commit `e185bfa1`; README, NOTICE, LICENSE-MIT-Steppe, LICENSE-APACHE-2.0 there); the same files stay in `Data/ai-image-gen/_models/steppe` |


## Ported formulas (Nano Banana 3 dense perception, 2026-12-09)

`scripts/depth/nb3.mjs` decodes Nano Banana 3's metric depth and surface normals. No code was copied verbatim; the formulas were
re-implemented in JavaScript from:

| Source | Licence | What |
|---|---|---|
| Google Gemini cookbook, `quickstarts/Promptable_visual_perception.ipynb` (github.com/google-gemini/cookbook) | Apache-2.0 | the rounded-corner RGB colour path of the metric depth (corner radius 10/255), the projection onto it, metres = 10·((1−w)^−0.5 − 1), the normals encoding R = (1−nx)/2, G = (1+ny)/2, B = (1+nz)/2; the depth / normals prompts' colour scales |
| xikhar/playbanana3, `src/maps.js` | MIT | off-path cut (distance > 0.28 → no depth), w ≥ 0.992 → sky, rainbow-vs-grey test by mean saturation > 0.2 |
