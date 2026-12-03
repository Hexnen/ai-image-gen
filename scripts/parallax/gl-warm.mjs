// Background link of shader programs: since 2026-12-03 the shared library moinen-glwarm (scripts/shared/glwarm/, vendored
// byte-identically from Data/dev-shared/moinen-glwarm: never edit it here, run its sync.mjs). warmProgram: one PIXI 7 program
// linked in the background (the GLSL 1 relink too), one link per program at a time; since glwarm 1.1.0 (same day) the LINKED program
// is adopted by PIXI (no second compile) once the caller needs it (`ready`) and the GPU has caught up (a fence) and an idle callback -
// before, PIXI's own compile right after the link waited in the GPU process behind a cold scene load (the thick tokens 126 ms on a
// player reload). linkDone: a raw WebGL2 program's link waited for frame by frame.
// This path stays: the thick tokens, token parallax, ParallaxRenderer.createAsync and api.parallaxLib (warmProgram / warmReady)
// import it, and Map Parallax's dev tools load it by URL.
export { warmProgram, warmReady, linkDone } from "../shared/glwarm/index.mjs";
