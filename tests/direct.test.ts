import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type RequestListener } from "node:http";
import { test, type TestContext } from "node:test";
import type { Connection } from "../server/connections";
import { predictDirect } from "../server/direct";

const request = {
  requestId: "test-request",
  model: "selected-model", instructions: "Predict the next message.", effort: "low",
  prompt: '[{"role":"user","text":"先看看"}]', candidateCount: 1,
};

async function listen(t: TestContext, handler: RequestListener): Promise<Connection> {
  const server = createServer(handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    provider: "codex", endpoint: new URL("http://127.0.0.1:" + address.port + "/v1/responses"),
    headers: { authorization: "Bearer synthetic-key" },
  };
}

test("Responses sends only a user prompt and instructions and accepts the final SSE message", async t => {
  const answer = "先说一下你的判断";
  const final = {
    status: "completed", usage: { input_tokens: 42, output_tokens: 8 },
    output: [
      { type: "reasoning", summary: [] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: answer }] },
    ],
  };
  const connection = await listen(t, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, "Bearer synthetic-key");
    assert.equal(req.headers["x-api-key"], undefined);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.model, request.model);
    assert.equal(body.instructions, request.instructions);
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.tools, undefined);
    assert.equal(body.previous_response_id, undefined);
    assert.equal(body.reasoning.effort, "low");
    assert.equal(body.max_output_tokens, 256 + 256);
    assert.equal(body.input.length, 1);
    assert.equal(body.input[0].role, "user");
    assert.ok(body.input[0].content[0].text.includes(request.prompt));
    assert.ok(!raw.includes("synthetic-key"));
    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8" });
    res.write('data: {"type":"response.output_text.delta","delta":"不完整"}\r\n\r\n');
    const bytes = Buffer.from("event: response.completed\r\ndata: " +
      JSON.stringify({ type: "response.completed", response: final }) + "\r\n\r\n");
    const split = bytes.indexOf(Buffer.from(answer)) + 1;
    res.write(bytes.subarray(0, split));
    setImmediate(() => res.end(bytes.subarray(split)));
  });
  assert.equal(await predictDirect(connection, request, new AbortController().signal), answer);
});

test("Messages passes Claude reasoning options, strips CLI-only context markers and ignores thinking", async t => {
  const connection = await listen(t, async (req, res) => {
    assert.equal(req.headers["x-api-key"], "synthetic-key");
    assert.equal(req.headers["anthropic-version"], "2023-06-01");
    assert.equal(req.headers.authorization, undefined);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    assert.equal(body.system, request.instructions);
    assert.equal(body.tools, undefined);
    assert.ok(body.max_tokens > 0);
    if (body.model === "example") {
      assert.deepEqual(body.thinking, { type: "disabled" });
      assert.equal(body.output_config, undefined);
    } else {
      assert.equal(body.model, request.model);
      assert.deepEqual(body.output_config, { effort: "low" });
    }
    assert.ok(body.messages[0].content.includes(request.prompt));
    res.end(JSON.stringify({
      type: "message", role: "assistant", stop_reason: "end_turn",
      content: [{ type: "thinking", thinking: "private" }, { type: "text", text: "下一步呢？" }],
    }));
  });
  connection.provider = "claude";
  connection.headers = { "x-api-key": "synthetic-key" };
  for (const input of [request, { ...request, model: "example[1m]", effort: "off" }]) {
    assert.equal(await predictDirect(connection, input, new AbortController().signal), "下一步呢？");
  }
});

test("a gateway may reply with JSON but failed, truncated, tool or refusal results never become drafts", async t => {
  let data: unknown;
  const connection = await listen(t, (_, res) => res.end(JSON.stringify(data)));
  const run = () => predictDirect(connection, request, new AbortController().signal);
  data = { output_text: "完整回复", usage: { input_tokens: null } };
  assert.equal(await run(), "完整回复");
  for (data of [
    { status: "incomplete", output_text: "partial" },
    { status: "failed", output_text: "partial" },
    { error: { message: "synthetic-key" }, output_text: "error" },
    { status: "completed", output_text: "Bearer synthetic-key" },
    { output: [{ type: "message", content: [{ type: "refusal", refusal: "no" }] }], output_text: "unsafe" },
    { output: [{ type: "function_call" }], output_text: "unsafe" },
    { output: [{ type: "message", role: "user", content: [{ type: "output_text", text: "input" }] }] },
  ]) await assert.rejects(run(), { reason: "directFailed" });
  connection.provider = "claude";
  for (const stop_reason of ["max_tokens", "refusal", "tool_use", null]) {
    data = { stop_reason, content: [{ type: "text", text: "partial" }] };
    await assert.rejects(run(), { reason: "directFailed" });
  }
});

test("a truncated event stream, invalid JSON and oversized payload fail safely", async t => {
  const connection = await listen(t, (req, res) => {
    if (req.url === "/invalid") return res.end("{");
    if (req.url === "/large") return res.end(" ".repeat(1_048_577) + '{"output_text":"text"}');
    res.setHeader("content-type", "text/event-stream");
    res.end('data: {"type":"response.output_text.delta","delta":"partial"}\n\ndata: [DONE]\n\n');
  });
  for (const path of ["/stream", "/invalid", "/large"]) {
    connection.endpoint.pathname = path;
    await assert.rejects(predictDirect(connection, request, new AbortController().signal), { reason: "directFailed" });
  }
});

test("streaming gateways may omit the final output array, but must finish without tools or refusals", async t => {
  const connection = await listen(t, (req, res) => {
    res.setHeader("content-type", "text/event-stream");
    const send = (event: unknown) => res.write("data: " + JSON.stringify(event) + "\n\n");
    send({ type: "response.output_text.delta", delta: "两" });
    send({ type: "response.output_text.delta", delta: "段" });
    if (req.url === "/refuse") send({ type: "response.refusal.done" });
    if (req.url === "/tool") send({ type: "response.output_item.added", item: { type: "function_call" } });
    if (req.url === "/item") send({
      type: "response.output_item.done",
      item: { type: "message", content: [{ type: "output_text", text: "完整文本" }] },
    });
    send({ type: "response.completed", response: { status: "completed", output: [] } });
    res.end();
  });
  const run = () => predictDirect(connection, request, new AbortController().signal);
  assert.equal(await run(), "两段");
  connection.endpoint.pathname = "/item";
  assert.equal(await run(), "完整文本");
  for (const path of ["/refuse", "/tool"]) {
    connection.endpoint.pathname = path;
    await assert.rejects(run(), { reason: "directFailed" });
  }
});

test("no redirect, retry, or raw error details for rejected requests", async t => {
  let count = 0;
  const connection = await listen(t, (req, res) => {
    count++;
    res.writeHead(Number(req.url?.slice(1)), { location: "/200" });
    res.end("synthetic-key");
  });
  const reasons = { 307: "directFailed", 401: "authFailed", 403: "authFailed", 429: "rateLimited", 500: "directFailed" };
  for (const [code, reason] of Object.entries(reasons)) {
    connection.endpoint.pathname = "/" + code;
    await assert.rejects(predictDirect(connection, request, new AbortController().signal), { reason, message: reason });
  }
  assert.equal(count, Object.keys(reasons).length);
});

test("aborting a prediction cancels an in-flight body read and skips pre-aborted requests", async t => {
  let count = 0;
  const controller = new AbortController();
  const connection = await listen(t, (_, res) => {
    count++;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write('data: {"type":"response.created"}\n\n');
    setTimeout(() => controller.abort(), 10);
  });
  assert.equal(await predictDirect(connection, request, controller.signal), "");
  assert.equal(await predictDirect(connection, request, controller.signal), "");
  assert.equal(count, 1);
});

test("contradictory completion cannot override refusal, incomplete output or tool events", async t => {
  let event: unknown;
  const connection = await listen(t, (_req, res) => {
    res.setHeader("content-type", "text/event-stream");
    res.write("data: " + JSON.stringify(event) + "\n\n");
    res.end('data: {"type":"response.completed","response":{"status":"completed","output_text":"unsafe"}}\n\n');
  });
  const cases = [
    [{ type: "response.output_item.done", item: { type: "message", status: "incomplete" } }, "incomplete"],
    [{ type: "response.output_item.done", item: { type: "message", content: [{ type: "refusal" }] } }, "refusal"],
    [{ type: "response.content_part.added", part: { type: "refusal" } }, "refusal"],
    [{ type: "response.function_call_arguments.delta", delta: "private" }, "tool"],
    [{ type: "response.output_item.done", item: { type: "function_call" } }, "tool"],
    [{ type: "response.incomplete" }, "incomplete"],
  ] as const;
  for (const [frame, detail] of cases) {
    event = frame;
    await assert.rejects(predictDirect(connection, request, new AbortController().signal),
      { reason: "directFailed", detail });
  }
});
