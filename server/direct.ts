import { z } from "zod";
import { PredictionError, type Connection } from "./connections";

interface PredictionRequest {
  model: string;
  effort?: string;
  instructions: string;
  prompt: string;
  candidateCount: number;
}

function requestBody(provider: Connection["provider"], request: PredictionRequest) {
  const { model, effort, instructions, prompt, candidateCount } = request;
  const text = "Conversation JSON:\n" + prompt + "\nPredict now.";
  // The output limit includes hidden reasoning tokens even when using the model's default effort.
  const limit = 256 * candidateCount + (effort === "off" || effort === "none" ? 0 : 768);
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

function extract(provider: Connection["provider"], payload: unknown) {
  if (provider === "claude") {
    const result = messages.safeParse(payload);
    if (!result.success) return;
    const { content, usage } = result.data;
    return { text: content.flatMap(block => block.type === "text" ? [block.text] : []).join("\n"), usage };
  }
  const result = responses.safeParse(payload);
  if (!result.success) return;
  const { output, output_text, usage } = result.data;
  const text = output?.length ? output.flatMap(item => item.type === "message"
    ? item.content.map(block => block.text) : []).join("\n") : output_text;
  return { text, usage };
}

// Some Codex gateways require streaming. Only the terminal event may produce a draft.
// A transport disconnect must never turn a partial delta into an accepted suggestion.
async function readPayload(response: Response, onText: () => void) {
  if (!response.body) return;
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
      if (size > 1_048_576) return;
      buffer += decoder.decode(value, { stream: !done });
      if (stream) {
        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = done ? "" : frames.pop()!;
        for (const frame of frames) {
          const data = frame.split(/\r?\n/).filter(line => line.startsWith("data:"))
            .map(line => line.slice(5).trimStart()).join("\n");
          if (!data) continue;
          if (data === "[DONE]") return;
          const event = JSON.parse(data);
          if (["error", "response.failed", "response.incomplete", "response.refusal.delta", "response.refusal.done"].includes(event.type)) return;
          if (event.type === "response.output_text.delta" && typeof event.delta === "string") {
            onText();
            deltas += event.delta;
          }
          if (event.type === "response.output_item.added" || event.type === "response.output_item.done") {
            if (!["reasoning", "message"].includes(event.item?.type)) return;
            if (event.type === "response.output_item.done" && event.item.type === "message") completedItems.push(event.item);
          }
          if (event.type === "response.completed") {
            const final = event.response;
            if (!final || final.output?.length || final.output_text) return final;
            // Some compatible gateways return usage only in the terminal event.
            if (completedItems.length) return { ...final, output: completedItems };
            return { ...final, output_text: deltas };
          }
        }
      }
      if (done) return stream ? undefined : JSON.parse(buffer);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function predictDirect(connection: Connection, request: PredictionRequest, signal: AbortSignal) {
  const { provider, endpoint, headers } = connection;
  const start = Date.now();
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
      if (response.status === 401 || response.status === 403) throw new PredictionError("authFailed");
      if (response.status === 429) throw new PredictionError("rateLimited");
      throw new PredictionError("directFailed");
    }
    let firstTextMs: number | undefined;
    const result = extract(provider, await readPayload(response, () => { firstTextMs ??= Date.now() - start; }));
    if (signal.aborted) return "";
    if (!result?.text) throw new PredictionError("directFailed");
    // A misconfigured proxy can echo its request headers inside a successful message.
    const credential = headers.authorization?.slice("Bearer ".length) ?? headers["x-api-key"];
    if (credential && result.text.includes(credential)) throw new PredictionError("directFailed");
    const { usage } = result;
    console.info("prediction.usage", {
      provider, headersMs, firstTextMs, requestMs: Date.now() - start,
      inputTokens: usage?.input_tokens, outputTokens: usage?.output_tokens,
      cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? usage?.cache_read_input_tokens,
      cacheWriteInputTokens: usage?.cache_creation_input_tokens,
    });
    return result.text;
  } catch (error) {
    if (signal.aborted) return "";
    if (error instanceof PredictionError) throw error;
    throw new PredictionError("directFailed");
  }
}
