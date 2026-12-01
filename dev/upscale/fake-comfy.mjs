// A stand-in ComfyUI for live tests WITHOUT the real one (no GPU, no model, nothing downloaded): answers the calls
// scripts/upscale/steppe.mjs makes (probe, upload, prompt, history, view, queue, free) and returns the uploaded picture
// unchanged as the "upscaled" tile after DELAY ms. CORS open (the lane page calls it from another origin).
//   node dev/upscale/fake-comfy.mjs [port=8199] [delayMs=2500]
// Used by dev/upscale/tile-cleanup-live.mjs phase3 (D215: a running job dropped from another window stops and empties).
import http from "node:http";

const port = Number(process.argv[2] ?? 8199), delay = Number(process.argv[3] ?? 2500);
const MODEL = "steppe_flux_2_200M_1step.safetensors", VAE = "flux2-vae.safetensors";
const uploads = new Map();   // name -> Buffer
const prompts = new Map();   // id -> {at, image}
let seq = 0;

const send = (res, status, body, type = "application/json") => {
  res.writeHead(status, { "Content-Type": type, "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" });
  res.end(typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body));
};
const read = (req) => new Promise((ok) => { const c = []; req.on("data", (d) => c.push(d)); req.on("end", () => ok(Buffer.concat(c))); });

/** The file part of a multipart body (the `image` field), raw bytes. */
function filePart(buf, ctype) {
  const b = Buffer.from(`--${/boundary=([^;]+)/.exec(ctype)?.[1]}`);
  let i = buf.indexOf(b);
  while (i >= 0) {
    const next = buf.indexOf(b, i + b.length);
    const part = buf.subarray(i + b.length, next < 0 ? buf.length : next);
    const head = part.indexOf("\r\n\r\n");
    if (/name="image"/.test(part.subarray(0, head).toString())) return part.subarray(head + 4, part.length - 2);
    i = next;
  }
  return null;
}

http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  if (req.method === "OPTIONS") return send(res, 204, "");
  if (p === "/object_info/SteppeUpscaleLatent") return send(res, 200, { SteppeUpscaleLatent: {} });
  if (p === "/models/latent_upscale_models") return send(res, 200, [MODEL]);
  if (p === "/models/vae") return send(res, 200, [VAE]);
  if (p === "/upload/image") {
    const buf = await read(req);
    const name = `up-${++seq}.png`;
    uploads.set(name, filePart(buf, req.headers["content-type"] ?? ""));
    return send(res, 200, { name, subfolder: "moinens-ai-gen", type: "input" });
  }
  if (p === "/prompt") {
    const body = JSON.parse((await read(req)).toString() || "{}");
    const image = Object.values(body.prompt ?? {}).map((n) => n?.inputs?.image).find(Boolean) ?? "";
    const id = `fake-${++seq}`;
    prompts.set(id, { at: Date.now(), image: image.split("/").pop() });
    return send(res, 200, { prompt_id: id, number: seq, node_errors: {} });
  }
  if (p.startsWith("/history/")) {
    const id = decodeURIComponent(p.slice(9)), q = prompts.get(id);
    if (!q || Date.now() - q.at < delay) return send(res, 200, {});
    return send(res, 200, { [id]: { status: { status_str: "success", completed: true }, outputs: { 30: { images: [{ filename: q.image, subfolder: "", type: "temp" }] } } } });
  }
  if (p === "/view") {
    const b = uploads.get(u.searchParams.get("filename") ?? "");
    return b ? send(res, 200, b, "image/png") : send(res, 404, { error: "no such image" });
  }
  if (p === "/queue" || p === "/interrupt" || p === "/free") { await read(req); return send(res, 200, { queue_running: [], queue_pending: [] }); }
  send(res, 404, { error: "not here" });
}).listen(port, "127.0.0.1", () => console.log(`fake ComfyUI on http://127.0.0.1:${port} (delay ${delay} ms)`));
