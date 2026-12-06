# Runware engine: owner decisions

Owner request 2026-12-06: Runware integration in ai-gen (user enters the API key; Runware models above all for cutout,
upscale and depth). Built in commit 6416fc8 (scripts/runware/, mocked tests dev/test-runware.mjs).

Accepted by the owner 2026-12-06 ("Tak"), all provisional choices:
1. Default cutout model: BiRefNet General `runware:112@5` ($0.0006 per 1024²).
2. Depth via Runware sits under the existing paid engine "Image model (paid)", not its own engine entry.
3. Runware image generation: a follow-up, not now.
4. Clarity / CCSR: model defaults for steps and strength (not sent).
5. Pipeline: when ToonOut fails, Runware is the paid stand-in before OpenAI when a Runware key exists.

First real test 2026-12-06 (owner's key on the owner's server, world invincible, GM; total spend $0.0025; evidence in
dev/shots/runware/, gitignored):
- key check: 200 {data:[]} for the good key (apiKey in the body, no header), 401 {errors:[{code:"invalidApiKey",
  taskUUID:"N/A", parameter:"apiKey"}]} for a bad one. PASS.
- cutout BiRefNet General, 1024x1024 webp sent as a data URI: shown "about $0.0006" (wallet line rounds to $0.001), booked
  0.0006, ~3.1 s, 1024x1024 RGBA PNG back. PASS.
- upscale Real-ESRGAN x2, one 1024x1024 tile: shown $0.001 (0.0006 rounded), booked 0.0006, ~6.6 s, 2048x2048 PNG. PASS.
- depth ControlNet Depth, 1149x2048 sent: shown $0.0030 (linear in pixels), booked 0.0013 -> depth is priced per image;
  fixed in runware-core.mjs (DEPTH_MODELS flat), re-checked live: now shows $0.0013. Guide image = 8-bit RGB PNG, R=G=B,
  at the size sent; near = white confirmed (roofs and containers bright, ground dark); saved map 16-bit grey at the source
  size, sidecar near "bright", index entry written; parallax: near blocks move with the pointer, ground against it (block
  motion vs depth r = 0.74). PASS.
- reply rows carry their own taskType ("imageBackgroundRemoval", "imageUpscale", "imageControlNetPreProcess") and
  inputImageUUID; rows are matched by taskUUID (unchanged code). base64Data always came back: im.runware.ai CORS was not
  needed and is still unchecked.
Still unverified: CORS on im.runware.ai, getResponse polling (no task took > 120 s), error replies of paid tasks, price
of other models / factors and of cutout above 1024².
