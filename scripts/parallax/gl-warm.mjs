// Background link of a PIXI 7 program (one copy since 2026-12-02: the thick tokens here and Moinen's Map Parallax, through
// api.parallaxLib, used to keep one each; the pattern is moinen-maps' gl-warm.mjs). With KHR_parallel_shader_compile a
// throwaway twin of the program is compiled and linked exactly as PIXI 7's generateProgram will, polled once a frame without
// blocking; the browser's program cache then holds it, and PIXI's own compile (a shader bound once here) is a cache hit.
// Uses the page globals PIXI and requestAnimationFrame only when called.

const nextFrame = () => new Promise((res) => {
  let t = 0; const id = requestAnimationFrame(() => { clearTimeout(t); res(); });
  t = setTimeout(() => { cancelAnimationFrame(id); res(); }, 50);
});

/**
 * Link PIXI.Program `p` for `renderer` in the background while `live()` holds.
 *   label    the console prefix of a failed link
 *   noExt    without the extension: "skip" (PIXI compiles it on first use) or "compile" (compile it now, blocking)
 * @returns {Promise<"ready"|"linked"|"compiled"|"noext"|"failed"|"gone">} ready: PIXI had it already; linked: linked in the
 *   background and compiled by PIXI (a cache hit); compiled: no extension, compiled now; noext: no extension, nothing done;
 *   failed: the link (or PIXI's compile) failed, logged; gone: live() turned false
 */
export async function warmProgram(renderer, p, live = () => true, { label = "parallax", noExt = "skip" } = {}) {
  const gl = renderer?.gl, uid = renderer?.CONTEXT_UID;
  if (!gl || p.glPrograms?.[uid]) return "ready";
  const ext = gl.getExtension?.("KHR_parallel_shader_compile");
  if (!ext && noExt !== "compile") return "noext";
  if (ext) {
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
    const vs = sh(gl.VERTEX_SHADER, p.vertexSrc), fs = sh(gl.FRAGMENT_SHADER, p.fragmentSrc), prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    try {
      while (live() && !gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) await nextFrame();
      if (!live()) return "gone";
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        console.warn(`${label} | program link failed`, gl.getProgramInfoLog(prog), gl.getShaderInfoLog(fs));
        return "failed";
      }
    } finally { gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); }
    await nextFrame();
  }
  if (!live()) return "gone";
  if (p.glPrograms?.[uid]) return ext ? "linked" : "ready";
  try { renderer.shader.bind(new PIXI.Shader(p, {}), true); renderer.shader.reset(); }
  catch (e) { console.warn(`${label} | program compile failed`, e); return "failed"; }
  return ext ? "linked" : "compiled";
}

/** A status of warmProgram that leaves the program usable now (PIXI has it). */
export const warmReady = (status) => status === "ready" || status === "linked" || status === "compiled";
