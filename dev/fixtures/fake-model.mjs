// Scripted fake Anthropic model (dev fixture): a `fetch` that answers Messages requests with real SSE streams, so the real
// transport, harness, caps and cost code run unchanged. No network, no key. Works in node (tests) and in a browser page
// (live checks: import it from /modules/moinens-ai-gen/dev/fixtures/fake-model.mjs and set it as a test hook).
// Shared by every test that needs a model (test-harness, test-sketch-agent, live checks): never copy these helpers.
//   const f = fakeModel((i, body) => reply({ text: "…", tools: [{ id, name, input }] }));  f.calls -> [{ url, body, headers, raw }]
//   script results: a reply | { status, body } (a JSON error answer) | { hang: true } (never answers; honours abort);
//   a reply may carry delayMs (between chunks) and hangAtEnd (the stream never closes).

/** One server-sent event. */
export const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
/** Messages answered so far (a live binding: ids made from it stay unique). */
export let seq = 0;
export const USAGE = { input_tokens: 300, cache_creation_input_tokens: 1000, cache_read_input_tokens: 6000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 0 }, output_tokens: 1 };

export const start = (usage = USAGE, model = "claude-sonnet-5-5") => sse("message_start", { type: "message_start", message: { id: `msg_fake_${++seq}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } });
export const bStart = (i, b) => sse("content_block_start", { type: "content_block_start", index: i, content_block: b });
export const bDelta = (i, d) => sse("content_block_delta", { type: "content_block_delta", index: i, delta: d });
export const bStop = (i) => sse("content_block_stop", { type: "content_block_stop", index: i });
export const mDelta = (stop, out = 200) => sse("message_delta", { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: out } });
export const mStop = () => sse("message_stop", { type: "message_stop" });

/** One reply: optional thinking + text, then tool calls [{ id, name, input, rawJson? }] (rawJson = a broken input as sent),
 *  stop reason (default tool_use / end_turn). Tool input arrives in two deltas, split after `split` characters. */
export function reply({ text = "", tools = [], stop, thinking = "plan", usage = USAGE, model = "claude-sonnet-5-5", out = 400, split = 6 } = {}) {
  const ch = [start(usage, model)];
  let i = 0;
  const block = (b, deltas) => { ch.push(bStart(i, b), ...deltas.map((d) => bDelta(i, d)), bStop(i)); i++; };
  if (thinking) block({ type: "thinking", thinking: "", signature: "" }, [{ type: "thinking_delta", thinking }, { type: "signature_delta", signature: `sig-${seq}` }]);
  if (text) block({ type: "text", text: "" }, [{ type: "text_delta", text }]);
  for (const tl of tools) {
    const json = tl.rawJson ?? JSON.stringify(tl.input ?? {});
    block({ type: "tool_use", id: tl.id, name: tl.name, input: {} }, [{ type: "input_json_delta", partial_json: json.slice(0, split) }, { type: "input_json_delta", partial_json: json.slice(split) }]);
  }
  ch.push(mDelta(stop ?? (tools.length ? "tool_use" : "end_turn"), out), mStop());
  return { chunks: ch };
}

const aborted = () => new DOMException("aborted", "AbortError");

/** A fetch answering request i with script(i, body) (or script[i], the last one repeated). `.calls` keeps every request. */
export function fakeModel(script) {
  const calls = [];
  const f = async (url, init) => {
    const i = calls.length;
    const body = JSON.parse(init.body);
    calls.push({ url, body, headers: init.headers, raw: init.body });
    const r = typeof script === "function" ? script(i, body) : script[Math.min(i, script.length - 1)];
    if (r.hang) return new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(aborted())));
    if (!r.chunks) return new Response(JSON.stringify(r.body ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    const enc = new TextEncoder();
    let k = 0;
    const stream = new ReadableStream({
      start(ctrl) { init.signal?.addEventListener("abort", () => { try { ctrl.error(aborted()); } catch { /* already closed */ } }); },
      async pull(ctrl) {
        if (r.delayMs) await new Promise((res) => setTimeout(res, r.delayMs));
        if (k >= r.chunks.length) { if (r.hangAtEnd) return new Promise(() => {}); try { ctrl.close(); } catch { /* errored */ } return; }
        try { ctrl.enqueue(enc.encode(r.chunks[k++])); } catch { /* errored */ }
      }
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "request-id": `req_fake_${i}` } });
  };
  f.calls = calls;
  return f;
}
