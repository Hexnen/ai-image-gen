# Runware engine: owner decisions

Owner request 2026-12-06: Runware integration in ai-gen (user enters the API key; Runware models above all for cutout,
upscale and depth). Built in commit 6416fc8 (scripts/runware/, mocked tests dev/test-runware.mjs).

Accepted by the owner 2026-12-06 ("Tak"), all provisional choices:
1. Default cutout model: BiRefNet General `runware:112@5` ($0.0006 per 1024²).
2. Depth via Runware sits under the existing paid engine "Image model (paid)", not its own engine entry.
3. Runware image generation: a follow-up, not now.
4. Clarity / CCSR: model defaults for steps and strength (not sent).
5. Pipeline: when ToonOut fails, Runware is the paid stand-in before OpenAI when a Runware key exists.

Not verified yet: real API calls (needs the owner's key and OK for one cheap call), real costs and output sizes, depth
output bit depth and near/far direction (assumed 8-bit, near = white), CORS on im.runware.ai, the UI live in Foundry.
