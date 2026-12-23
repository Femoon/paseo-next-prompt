import { logPrediction, type FailureDetail } from "./log";
import { z } from "zod";
import { PredictionError, type Connection } from "./connections";

interface PredictionRequest {
  requestId: string;
  model: string;
  effort?: string;
  instructions: string;
  prompt: string;
  candidateCount: number;
}

function requestBody(provider: Connection["provider"], request: PredictionRequest) {
  const { model, effort, instructions, prompt, candidateCount } = request;
  const text = "Conversation JSON:\n" + prompt + "\nPredict now.";
  // The output limit includes hidden reasoning tokens. Keep the allowance tight for low effort
  // so a verbose model cannot spend hundreds of tokens before writing a short suggestion.
  const reasoning = effort === "off" || effort === "none" ? 0
    : effort === "medium" ? 512
    : effort && effort !== "minimal" && effort !== "low" ? 768 : 256;
  const limit = 256 * candidateCount + reasoning;
  if (provider === "codex") {
    return {
      model, instructions, store: false, stream: true, max_output_tokens: limit,
      input: [{ role: "user", content: [{ type: "input_text", text }] }],
      ...(effort && { reasoning: { effort: effort === "off" ? "none" : effort } }),
    };
  }
  // [1m] is a Claude Code context-window selector, not part of the Messages model ID.
  return {
    model: model.replace(/\[1m\]$/i, ""), system: instructions, max_tokens: limit,
    messages: [{ role: "user", content: text }],
    ...(effort === "off" || effort === "none" ? { thinking: { type: "disabled" } }
      : effort ? { output_config: { effort } } : {}),
  };
}

const usage = z.object({
  input_tokens: z.number().nonnegative().optional(),
  output_tokens: z.number().nonnegative().optional(),
  input_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullish(),
  cache_read_input_tokens: z.number().optional(),
  cache_creation_input_tokens: z.number().optional(),
}).nullish().catch(undefined);

const responses = z.object({
  status: z.literal("completed").optional(),
  error: z.null().optional(),
  incomplete_details: z.null().optional(),
  output: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("reasoning") }),
    z.object({
      type: z.literal("message"), role: z.literal("assistant").optional(),
      status: z.literal("completed").optional(),
      content: z.array(z.object({ type: z.literal("output_text"), text: z.string() })),
    }),
  ])).optional(),
  output_text: z.string().optional(),
  usage,
});

const messages = z.object({
  type: z.literal("message").optional(),
  role: z.literal("assistant").optional(),
  stop_reason: z.enum(["end_turn", "stop_sequence"]),
  content: z.array(z.discriminatedUnion("type", [
    z.object({ type: z.literal("thinking") }),
    z.object({ type: z.literal("redacted_thinking") }),
    z.object({ type: z.literal("text"), text: z.string() }),
  ])),
  usage,
});

function fail(detail: FailureDetail): never {
  throw new PredictionError("directFailed", detail);
}

// A later summary cannot make an earlier refusal, tool or incomplete item usable.
function checkItem(item: unknown, done: boolean) {
  if (!item || typeof item !== "object" || !("type" in item)) fail("invalid_response");
  if (item.type !== "message" && item.type !== "reasoning") fail("tool");
  if ("status" in item && item.status !== "completed" && (done || item.status !== "in_progress")) fail("incomplete");
  if (item.type === "message" && "content" in item && Array.isArray(item.content)) {
    for (const part of item.content) {
      if (part?.type === "refusal") fail("refusal");
      if (part?.type !== "output_text") fail("invalid_response");
    }
  }
}

function extract(provider: Connection["provider"], payload: unknown) {
  if (provider === "claude") {
    if (payload && typeof payload === "object" && "stop_reason" in payload) {
      if (payload.stop_reason === "refusal") fail("refusal");
      if (payload.stop_reason === "tool_use") fail("tool");
      if (payload.stop_reason === "max_tokens" || payload.stop_reason === "pause_turn") fail("incomplete");
    }
    const result = messages.safeParse(payload);
    if (!result.success) fail("invalid_response");
    const { content, usage } = result.data;
    return { text: content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n"), usage };
  }
  if (payload && typeof payload === "object") {
    if ("error" in payload && payload.error) fail("gateway_error");
    if ("status" in payload && payload.status === "failed") fail("gateway_error");
    if ("status" in payload && payload.status !== "completed") fail("incomplete");
    if ("output" in payload && Array.isArray(payload.output)) {
      for (const item of payload.output) checkItem(item, true);
    }
  }
  const result = responses.safeParse(payload);
  if (!result.success) fail("invalid_response");
  const { output, output_text, usage } = result.data;
  const text = output?.length ? output.flatMap(item => item.type === "message"
    ? item.content.map(block => block.text) : []).join("\n") : output_text;
  return { text, usage };
}

// Some Codex gateways require streaming. Only the terminal event may produce a draft.
// A transport disconnect must never turn a partial delta into an accepted suggestion.
async function readPayload(response: Response, onText: () => void) {
  if (!response.body) fail("empty");
  const stream = response.headers.get("content-type")?.toLowerCase().includes("text/event-stream");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let size = 0;
  let deltas = "";
  const completedItems: unknown[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      size += value?.byteLength ?? 0;
      if (size > 1_048_576) fail("too_large");
      buffer += decoder.decode(value, { stream: !done });
      if (stream) {
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = done ? "" : frames.pop()!;
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trimStart()).join("\n");
          if (!data) continue;
          if (data === "[DONE]") fail("stream_interrupted");
          const event = JSON.parse(data);
          if (typeof event?.type !== "string") fail("invalid_response");
          if (event.type === "error" || event.type === "response.failed") fail("gateway_error");
          if (event.type === "response.incomplete" || event.type === "response.cancelled") fail("incomplete");
          if (event.type.startsWith("response.refusal.") || event.part?.type === "refusal") fail("refusal");
          if (/^response\..*_call(?:[._]|$)/.test(event.type)) fail("tool");
          if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
            onText();
            deltas += event.delta;
          }
          if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
            checkItem(event.item, event.type === "response.output_item.done");
            if (event.type === "response.output_item.done" && event.item.type === "message") completedItems.push(event.item);
          }
          if (event.type === "response.completed") {
            const final = event.response;
            if (!final || typeof final !== "object" || Array.isArray(final)) fail("invalid_response");
            if (final.output !== undefined && !Array.isArray(final.output)) fail("invalid_response");
            if (final.output?.length || final.output_text) return final;
            // Some compatible gateways return usage only in the terminal event.
            if (completedItems.length) return { ...final, output: completedItems };
            return { ...final, output_text: deltas };
          }
        }
      }
      if (done) return stream ? fail("stream_interrupted") : JSON.parse(buffer);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function predictDirect(connection: Connection, request: PredictionRequest, signal: AbortSignal) {
  const { provider, endpoint, headers } = connection;
  const start = Date.now();
  let reading = false;
  try {
    if (signal.aborted) return "";
    const response = await fetch(endpoint, {
      method: "POST", signal, redirect: "error",
      headers: {
        "content-type": "application/json", ...headers,
        ...(provider === "claude" && { "anthropic-version": "2023-06-01" }),
      },
      body: JSON.stringify(requestBody(provider, request)),
    });
    const headersMs = Date.now() - start;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401 || response.status === 403) throw new PredictionError("authFailed", "http", response.status);
      if (response.status === 429) throw new PredictionError("rateLimited", "http", response.status);
      throw new PredictionError("directFailed", "http", response.status);
    }
    reading = true;
    let firstTextMs: number | undefined;
    const result = extract(provider, await readPayload(response, () => { firstTextMs ??= Date.now() - start; }));
    if (signal.aborted) return "";
    if (!result.text) fail("empty");
    // A misconfigured proxy can echo its request headers inside a successful message.
    const credential = headers.authorization?.slice("Bearer ".length) ?? headers["x-api-key"];
    if (credential && result.text.includes(credential)) fail("unsafe_output");
    const { usage } = result;
    logPrediction("usage", {
      requestId: request.requestId,
      provider, headersMs, firstTextMs, requestMs: Date.now() - start,
      inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
      cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens,
      cacheWriteInputTokens: usage?.cache_creation_input_tokens,
    });
    return result.text;
  } catch (error) {
    if (signal.aborted) return "";
    if (error instanceof PredictionError) throw error;
    return fail(error instanceof SyntaxError ? "invalid_json" : reading ? "stream_interrupted" : "network");
  }
}
