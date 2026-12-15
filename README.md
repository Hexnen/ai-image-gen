# Moinen's AI Gen

[![Foundry VTT v14](https://img.shields.io/badge/Foundry_VTT-v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/ai-image-gen?label=release)](https://github.com/Hexnen/ai-image-gen/releases/latest)

AI pictures for Foundry VTT, made by the GM without leaving the table: portraits and tokens for actors, icons for items
and macros, whole battle maps, and edits to the maps you already have. It works with **OpenAI**, **Google Gemini** and
**OpenRouter**, shows the price before anything is sent, and can send work through the providers' **Batch** APIs at
about half price.

![The image types window: provider, model, size, quality, saved file and prompt per type](docs/images/image-types.webp)
<sub>Every kind of picture (system + document + subtype) has its own model, size, quality, prompt template and references.</sub>

## Contents

- [Features](#features)
- [Characters and documents](#characters-and-documents)
- [Maps and scenes](#maps-and-scenes)
- [Tracking work and money](#tracking-work-and-money)
- [Installation](#installation)
- [Getting started](#getting-started)
- [API keys and privacy](#api-keys-and-privacy)
- [For module developers](#for-module-developers)
- [Credits](#credits)

## Features

| | |
|---|---|
| **Images for documents** | Portraits, tokens, item and macro icons from a short description, straight from the sheet |
| **Image types** | Per system, document and subtype: provider, model, size, quality, prompt template, references, saved-file format |
| **Now or Batch** | Pick a version in a preview window, or queue the work at the providers' batch price (up to 24 h) |
| **Prices up front** | Every button shows its estimate; daily, monthly and per-request limits stop runaway spending |
| **Character pipeline** | After a portrait: upscale, cutout, depth map, token and a bust for Talking Heads |
| **Readiness board** | All characters against all their pictures; select the gaps and fill them in one plan |
| **Maps** | Generate a scene, paint a map over walls you drew, change one area, make night or winter variants, upscale |
| **Free local tools** | Cutout, depth and upscale can run in the browser on your graphics card (WebGPU), at no cost |

## Characters and documents

Open an actor, item or macro sheet and click **Generate image with AI** in its title bar (or the sheet's menu). Describe
the picture, choose the target (portrait, token or both), the quality and **Now** or **Batch**. The magic wand next to
the description rewrites a few words into a fuller description with Claude (optional, needs an Anthropic key).

![The Generate image dialog for an actor and the Generate scene dialog](docs/images/generate.webp)
<sub>Left: generating a portrait, with the follow-up steps and the month's budget. Right: a new scene from a description.</sub>

- **Quality tiers** (Draft, Good, Best or your own) with the price of each.
- **Then:** the free follow-up steps that run on the new picture: upscale, cutout, depth, token, bust.
- **Versions:** ask for several and keep the one you like; the others are never applied.
- **History and undo** per document, so a replaced portrait can come back.
- The **pipeline** can also run on the portrait an actor already has, without generating a new one.

## Maps and scenes

GM only. The module adds its own group to the scene controls and a row of buttons under the Scenes tab.

![The Scenes tab with the module's buttons and a scene tile](docs/images/scenes-sidebar.webp)
<sub>Scene tiles get Activate, Splash, Variants and Theatre menus; the buttons below open the map tools for the viewed scene.</sub>

| Tool | What it does |
|---|---|
| **Generate scene** | A new scene from a description: flat top-down map, top-down with central perspective, or a theatre-of-the-mind picture. Styles: realistic, painted, ink, comic |
| **Map from sketch** | Draw walls, doors, windows, lights and labelled shapes with Foundry's own tools; the model paints the map over them and your walls stay where they are |
| **Sketch agent** | Describe a place in chat and Claude builds the sketch for you (walls, rooms, furniture, lights); it never paints, you review and paint |
| **AI Tile** | Mark a rectangle on the map and say what should change there; the result is pasted as a tile, hidden from players until you reveal it |
| **Variants** | Night, dusk, winter, ruined, overgrown, flooded, burned, a new art style or your own wish, at the same framing |
| **Upscale** | Enlarges the map in overlapping tiles, with an image model (paid) or Steppe in the browser (free) |
| **Generate depth** | A depth map for the scene (browser model, image model or Runware) |
| **History, Flatten** | Jump back to an earlier map or sketch version; bake floor tiles into the map picture (reversible) |

Dropping a picture on the Scenes tab creates a scene from it.

![Map from sketch with the schematic sent to the painter, and the AI Tile window](docs/images/sketch-tile.webp)
<sub>Left: Map from sketch for a tavern at a crossroads, in central perspective; the schematic is exactly what the model receives. Right: AI Tile on the painted tavern, with the red frame marking the part of the courtyard to change.</sub>

![The Map variants and Upscale windows](docs/images/variants-upscale.webp)
<sub>Variants and Upscale for a theatre-of-the-mind picture of a bunker: both show the request size, the number of tiles and the estimated price before you start.</sub>

## Tracking work and money

![The Readiness board with gaps selected for four characters](docs/images/readiness.webp)
<sub>Readiness: which pictures each character has. "Select gaps" builds an ordered plan with its total price.</sub>

![The Studio window with the generation history](docs/images/studio.webp)
<sub>Studio: pictures waiting for a pick, work in progress, failures and history, with links to the batch list and the call log.</sub>

Each paid call is written to a call log with its real cost. Limits (per day, per month, per request and per batch) live
in the settings; a limit of 0 means no limit.

## Installation

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click **Install**:

```
https://github.com/Hexnen/ai-image-gen/releases/latest/download/module.json
```

Then enable **Moinen's AI Gen** in your world.

**Requirements**

- Foundry VTT **v14**.
- A GM account: only GMs generate, players never see the tools or the keys.
- An API key from at least one provider: OpenAI, Google Gemini or OpenRouter. Optional: Anthropic (wand, sketch
  agent, AI builder) and Runware (paid cutout, upscale and depth).
- For the free browser tools (cutout, depth, Steppe upscale): a browser with WebGPU. Their models are downloaded once,
  only after you confirm; see [the reference](docs/REFERENCE.md#cutout-model-toonout-on-a-server) for setting the
  cutout model up on your own server.

## Getting started

1. Open the module's settings (the gear in its scene-control group, or **Configure Settings → Moinen's AI Gen**).
2. **Start** tab: paste your API key(s), press **Check**, then **Save**.
3. **Budget** tab: set a monthly limit you are comfortable with.
4. Open any actor sheet, click **Generate image with AI**, describe the picture and press **Generate now**.

![The settings window: first steps and API keys](docs/images/settings.webp)
<sub>Settings: a short checklist, then the keys. The fields shown here are empty.</sub>

Each image type works with its defaults until you change it. **Starter templates** fill in a sensible prompt and size
for portraits, tokens, item icons and macro icons.

## API keys and privacy

- You bring your own keys. Calls go from the GM's browser straight to the provider; there is no server of ours in between.
- Keys are stored in the world for GMs only (a private, randomly named folder on the Foundry server) and are never sent
  to players. They are encoded, not encrypted: anyone with file access to the server, the world folder or a world backup
  can read them.
- Files under Foundry's `Data/` folder can be opened by anyone who knows their URL; that includes generated pictures
  and references. Do not put anything secret into a prompt or a reference image.
- Prices shown before a call are estimates from the providers' price lists; the call log keeps the real cost.

More in [Privacy & limits](docs/REFERENCE.md#privacy--limits).

## For module developers

Other modules can use the same core through `game.modules.get("moinens-ai-gen").api`: register their own image types,
estimate a price, generate a picture (Now or Batch) and handle the result themselves. The sketch tools and the map
history have APIs too. See [the reference](docs/REFERENCE.md#api-for-other-modules).

Interface languages: English and Polish.

## Credits

Third-party code and models (transformers.js, ONNX Runtime Web, Depth Anything, BiRefNet / ToonOut, Steppe) and their
licences are listed in [ATTRIBUTION.md](ATTRIBUTION.md). Detailed behaviour of every tool: [docs/REFERENCE.md](docs/REFERENCE.md).

Made by Hexnen. Bugs and ideas: [issues](https://github.com/Hexnen/ai-image-gen/issues).
