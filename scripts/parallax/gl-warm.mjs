// Background link of a PIXI 7 program (one copy since 2026-12-02: the thick tokens here and Moinen's Map Parallax, through
// api.parallaxLib, used to keep one each; the pattern is moinen-maps' gl-warm.mjs). With KHR_parallel_shader_compile a
// throwaway twin of the program is compiled and linked exactly as PIXI 7's generateProgram will, polled once a frame without
// blocking; the browser's program cache then holds it, and PIXI's own compile (a shader bound once here) is a cache hit.
// Uses the page globals PIXI and requestAnimationFrame only when called.
// 2026-12-03 (parallax perf: "Upłynnij, bez wycieków"): `linkDone` is the frame-by-frame wait of any program of a raw WebGL2
// context (ParallaxRenderer.createAsync: the sheet portraits and Talking Heads link their shaders without a page stall), and
// one background link runs per program at a time (six token filters loading together used to link six twins of one program).
import { nextFrame } from "../gpu-hold.mjs";

/**
 * Wait, one painted frame at a time, until program `prog` of context `gl` has finished compiling and linking in the
 * background (KHR_parallel_shader_compile). Nothing here blocks the page: only COMPLETION_STATUS_KHR is asked.
 * @returns {Promise<boolean>} true: done (or no extension: the caller's next status query compiles, as before); false: live()
 *   turned false or the context was lost meanwhile (also lost AND restored between two polls: the program belongs to the
 *   dead context, WebGL answers null for it; it used to be polled for ever)
 */
export async function linkDone(gl, prog, live = () => true) {
  const ext = gl?.getExtension?.("KHR_parallel_shader_compile");
  if (!ext) return live();
  // the first question a frame later: not in the task that started the link (ANGLE resolves part of it on the main thread)
  let st;
  do await nextFrame(); while (live() && !gl.isContextLost?.() && !(st = gl.getProgramParameter(prog, ext.COMPLETION_STATUS_KHR)) && st !== null);
  return live() && !gl.isContextLost?.() && st !== null;
}

const GLSL3 = /^[ \t]*#[ \t]*version[ \t]+300[ \t]+es[ \t]*$/m;   // PIXI's own test (generateProgram)
const twins = new WeakMap();   // PIXI.Program -> {uid, lives, promise}: the background link of that program now (one at a time)

/**
 * Link a throwaway twin of PIXI program `p` on `gl` in the background while any of `lives` (its callers' live()) holds;
 * -> true linked, false failed (logged), null every caller gone (stopped polling).
 */
function linkTwin(gl, p, label, lives) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const vs = sh(gl.VERTEX_SHADER, p.vertexSrc), fs = sh(gl.FRAGMENT_SHADER, p.fragmentSrc), prog = gl.createProgram();
  gl.attachShader(prog, vs); gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  return (async () => {
    try {
      const linked = async () => {
        if (!(await linkDone(gl, prog, () => lives.some((f) => f())))) return gl.isContextLost?.() ? false : null;
        if (gl.getProgramParameter(prog, gl.LINK_STATUS)) return true;
        console.warn(`${label} | program link failed`, gl.getProgramInfoLog(prog), gl.getShaderInfoLog(fs));
        return false;
      };
      let ok = await linked();
      // 2026-12-03 (parallax perf): PIXI 7 links a GLSL 1 program TWICE: then binds its attributes in name order and links
      // again (generateProgram). That second link was a cache miss: the token filter's first pass still blocked 160 ms.
      if (ok === true && !GLSL3.test(p.vertexSrc)) {
        const names = [];
        for (let i = 0, n = gl.getProgramParameter(prog, gl.ACTIVE_ATTRIBUTES); i < n; i++) {
          const a = gl.getActiveAttrib(prog, i);
          if (a && !a.name.startsWith("gl_")) names.push(a.name);
        }
        names.sort((x, y) => (x > y ? 1 : -1)).forEach((name, i) => gl.bindAttribLocation(prog, i, name));
        gl.linkProgram(prog);
        ok = await linked();
      }
      return ok;
    } finally { gl.deleteProgram(prog); gl.deleteShader(vs); gl.deleteShader(fs); }
  })();
}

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
    let job = twins.get(p);
    if (job?.uid === uid) job.lives.push(live);
    else {
      const lives = [live];
      job = { uid, lives, promise: linkTwin(gl, p, label, lives) };
      twins.set(p, job);
      job.promise.finally(() => { if (twins.get(p) === job) twins.delete(p); });
    }
    const ok = await job.promise;
    if (!live()) return "gone";
    // joined a link whose earlier callers had all gone (it stopped): start over
    if (ok === null) { if (twins.get(p) === job) twins.delete(p); return warmProgram(renderer, p, live, { label, noExt }); }
    if (!ok) return "failed";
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
