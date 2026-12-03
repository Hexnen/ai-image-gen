// Background link of shader programs: since 2026-12-03 the shared library moinen-glwarm (scripts/shared/glwarm/, vendored
// byte-identically from Data/dev-shared/moinen-glwarm: never edit it here, run its sync.mjs), the same code this file held
// before (warmProgram: one PIXI 7 program's throwaway twin linked in the background, the GLSL 1 relink too, then PIXI's own
// compile, a cache hit; one link per program at a time; linkDone: a raw WebGL2 program's link waited for frame by frame).
// This path stays: the thick tokens, token parallax, ParallaxRenderer.createAsync and api.parallaxLib (warmProgram / warmReady,
// used by Moinen's Map Parallax; plus-ultra's slash did until 2026-12-03) import it, and Map Parallax's dev tools load it by URL.
export { warmProgram, warmReady, linkDone } from "../shared/glwarm/index.mjs";
