// Scripted fake Anthropic model (dev fixture): a `fetch` that answers Messages requests with real SSE streams, so the real
// transport, harness, caps and cost code run unchanged. No network, no key. Works in node (tests) and in a browser page
// (live checks: import it from /modules/moinens-ai-gen/dev/fixtures/fake-model.mjs and set it as a test hook).
//   const f = fakeModel((i, body) => reply({ text: "…", tools: [{ id, name, input }] }));  f.calls -> [{ body }]

const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
let seq = 0;
export const USAGE = { input_tokens: 300, cache_creation_input_tokens: 1000, cache_read_input_tokens: 6000, cache_creation: { ephemeral_5m_input_tokens: 1000, ephemeral_1h_input_tokens: 0 }, output_tokens: 1 };

/** One reply: optional thinking + text, then tool calls [{ id, name, input }], stop reason (default tool_use / end_turn). */
export function reply({ text = "", tools = [], stop, thinking = "plan", usage = USAGE, model = "claude-sonnet-5-5", out = 400 } = {}) {
  const ch = [sse("message_start", { type: "message_start", message: { id: `msg_fake_${++seq}`, type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage } })];
  let i = 0;
  const block = (b, deltas) => { ch.push(sse("content_block_start", { type: "content_block_start", index: i, content_block: b })); for (const d of deltas) ch.push(sse("content_block_delta", { type: "content_block_delta", index: i, delta: d })); ch.push(sse("content_block_stop", { type: "content_block_stop", index: i })); i++; };
  if (thinking) block({ type: "thinking", thinking: "", signature: "" }, [{ type: "thinking_delta", thinking }, { type: "signature_delta", signature: `sig-${seq}` }]);
  if (text) block({ type: "text", text: "" }, [{ type: "text_delta", text }]);
  for (const tl of tools) { const json = JSON.stringify(tl.input ?? {}); block({ type: "tool_use", id: tl.id, name: tl.name, input: {} }, [{ type: "input_json_delta", partial_json: json.slice(0, 7) }, { type: "input_json_delta", partial_json: json.slice(7) }]); }
  ch.push(sse("message_delta", { type: "message_delta", delta: { stop_reason: stop ?? (tools.length ? "tool_use" : "end_turn"), stop_sequence: null }, usage: { output_tokens: out } }));
  ch.push(sse("message_stop", { type: "message_stop" }));
  return { chunks: ch };
}

/** A fetch answering request i with script(i, body) (or script[i], the last one repeated). `.calls` keeps every body. */
export function fakeModel(script) {
  const calls = [];
  const f = async (url, init) => {
    const i = calls.length;
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    const r = typeof script === "function" ? script(i, body) : script[Math.min(i, script.length - 1)];
    const enc = new TextEncoder();
    let k = 0;
    const stream = new ReadableStream({
      pull(ctrl) { if (k >= r.chunks.length) { ctrl.close(); return; } ctrl.enqueue(enc.encode(r.chunks[k++])); }
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "request-id": `req_fake_${i}` } });
  };
  f.calls = calls;
  return f;
}
