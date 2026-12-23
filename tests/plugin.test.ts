import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { gatewayStatus, interaction, predictions, preferences, type PredictionEvent, type Preferences } from "../shared/settings";

function plugin(t: TestContext, initial: Partial<Preferences> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "next-prompt-session-"));
  const { CODEX_HOME, CLAUDE_CONFIG_DIR } = process.env;
  process.env.CODEX_HOME = process.env.CLAUDE_CONFIG_DIR = directory;
  t.after(() => {
    for (const [key, value] of Object.entries({ CODEX_HOME, CLAUDE_CONFIG_DIR })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  writeFileSync(join(directory, "config.toml"), [
    'model_provider = "custom"', '[model_providers.custom]', 'base_url = "https://codex.example/v1"',
    'experimental_bearer_token = "fake-codex-key"', 'wire_api = "responses"',
  ].join("\n"));
  function setClaude(origin: string) {
    writeFileSync(join(directory, "settings.json"), JSON.stringify({ env: {
      ANTHROPIC_BASE_URL: origin, ANTHROPIC_AUTH_TOKEN: "fake-claude-token",
    } }));
  }
  setClaude("https://claude.example");
  const logs: unknown[] = [];
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(args));
  t.mock.method(console, "warn", (...args: unknown[]) => logs.push(args));
  const requests: { url: string; body: Record<string, unknown>; signal: AbortSignal }[] = [];
  const network = t.mock.method(globalThis, "fetch", async (url: URL, options: RequestInit) => {
    requests.push({ url: url.href, body: JSON.parse(String(options.body)), signal: options.signal! });
    const text = "批准\n建议先测哪一步？\n建议先测哪一步？\n需要多久？";
    return Response.json(url.pathname.endsWith("/responses") ? { output_text: text }
      : { stop_reason: "end_turn", content: [{ type: "text", text }] });
  });
  const events: PredictionEvent[] = [];
  const handlers = new Map<string, (input: unknown, context?: unknown) => unknown>();
  let settings = { status: "ready", values: preferences.schema.parse(initial) };
  let notify!: (value: typeof settings) => void;
  const cleanup = contribute({
    registerSettings: () => ({
      read: async () => settings,
      subscribe(listener: typeof notify) { notify = listener; return () => {}; },
    }),
    handle(contract: { name: string }, handler: (input: unknown, context?: unknown) => unknown) {
      handlers.set(contract.name, handler);
    },
    addHook(name: string, handler: (input: unknown, context?: unknown) => unknown) { handlers.set(name, handler); },
  } as unknown as PluginServerContext);
  t.after(cleanup);
  const agent = { id: "session", cwd: directory, provider: "claude" };
  function subscribe(id: string, target = events) {
    return handlers.get(predictions.name)!({ agentId: id }, {
      async push(event: PredictionEvent) { target.push(predictions.event.parse(event)); },
    }) as () => void;
  }
  const unsubscribe = subscribe(agent.id);
  function subscription() {
    const event = events.at(-1);
    assert.ok(event?.type === "suggest" && event.subscriptionId);
    return event.subscriptionId;
  }
  let turnId = "";
  const calls = { list: 0, create: 0, archive: 0 };
  const source = {
    refresh: async () => {},
    runtimeInfo: { model: "current", thinkingOptionId: "low" },
    timeline: { refetch: async () => ({ entries: [
      { turnId, item: { type: "user_message", text: "帮我检查性能" } },
      { turnId, item: { type: "assistant_message", text: "首先测量" } },
    ] }) },
  };
  const paseo = {
    agents: {
      ref: () => source,
      create: async () => {
        calls.create++;
        return {
          run: async () => ({ status: "idle", lastMessage: "原始路径" }),
          archive: async () => { calls.archive++; },
        };
      },
    },
    providers: {
      listModels: async () => {
        calls.list++;
        return { models: [{ id: "current", thinkingOptions: [{ id: "low" }] }] };
      },
    },
  };
  return {
    calls, logs, events, requests, network, agent, source, setClaude, unsubscribe,
    subscribe, subscription, paseo,
    before: (id: string) => handlers.get("agent.turn.before")!({ agent, turnId: id }),
    interact: (action: string, subscriptionId?: string, index = 0) => handlers.get(interaction.name)!(interaction.input.parse({
      agentId: agent.id, turnId, action, subscriptionId, index,
    })),
    entries: (event: string) => logs.flatMap(args => {
      const line = String((args as unknown[])[0]);
      const prefix = "prediction." + event + " ";
      return line.startsWith(prefix) ? [JSON.parse(line.slice(prefix.length))] : [];
    }),
    gateway: (confirmOrigin?: string) => handlers.get(gatewayStatus.name)!({ provider: "claude", confirmOrigin }),
    update(patch: Partial<Preferences>) {
      settings = { ...settings, values: preferences.schema.parse({ ...settings.values, ...patch }) };
      notify(settings);
    },
    async run(id: string, agentId = agent.id, signal?: AbortSignal) {
      turnId = id;
      await handlers.get("agent.turn.after")!({ agent: { ...agent, id: agentId }, turnId: id, outcome: { kind: "completed" } }, { paseo, signal });
    },
  };
}

test("follow and override route to their own gateways without per-turn catalog or helper calls", async t => {
  const p = plugin(t);
  await p.run("first");
  await p.run("first");
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].url, "https://claude.example/v1/messages");
  assert.equal(p.requests[0].body.model, "current");
  assert.deepEqual(p.requests[0].body.output_config, { effort: "low" });
  assert.deepEqual(p.events.at(-1), { type: "suggest", subscriptionId: p.subscription(), turnId: "first", choices: ["建议先测哪一步？"] });
  p.update({ provider: "codex", model: "chosen", effort: "medium", candidateCount: 2 });
  assert.equal(p.events.at(-1)?.type, "clear");
  await p.run("second");
  assert.equal(p.requests[1].url, "https://codex.example/v1/responses");
  assert.equal(p.requests[1].body.model, "chosen");
  assert.deepEqual(p.requests[1].body.reasoning, { effort: "medium" });
  assert.deepEqual(p.events.at(-1), { type: "suggest", subscriptionId: p.subscription(), turnId: "second", choices: ["建议先测哪一步？", "需要多久？"] });
  assert.deepEqual(p.calls, { list: 0, create: 0, archive: 0 });
  assert.doesNotMatch(JSON.stringify([p.logs, p.events, await p.gateway()]), /fake-|帮我检查性能/);
});

test("automatic effort caps the session's reasoning at low and skips effort for non-thinking models", async t => {
  const p = plugin(t);
  p.source.runtimeInfo = { model: "current", thinkingOptionId: "high" };
  await p.run("high");
  assert.deepEqual(p.requests[0].body.output_config, { effort: "low" });
  p.source.runtimeInfo = { model: "current" } as typeof p.source.runtimeInfo;
  await p.run("plain");
  assert.equal(p.requests[1].body.output_config, undefined);
  p.update({ provider: "codex", model: "current" });
  p.source.runtimeInfo = { model: "chosen", thinkingOptionId: "high" };
  // An explicit model with automatic effort consults the catalog once and then reuses the result.
  const list = p.calls.list;
  await p.run("first-other");
  await p.run("second-other");
  assert.equal(p.calls.list, list + 1);
  assert.deepEqual(p.requests[2].body.reasoning, { effort: "low" });
  assert.deepEqual(p.requests[3].body.reasoning, { effort: "low" });
  // A model the catalog does not report as thinking-capable keeps the model default.
  p.update({ provider: "codex", model: "chosen" });
  await p.run("explicit");
  assert.equal(p.requests[4].body.reasoning, undefined);
});

test("confirming a changed gateway affects future turns only and failures never run a fallback", async t => {
  const p = plugin(t);
  await p.run("a");
  p.setClaude("https://next.example");
  await p.run("b");
  assert.deepEqual(p.events.at(-1), { type: "error", reason: "gatewayChanged" });
  assert.equal(p.requests.length, 1);
  assert.deepEqual(await p.gateway("https://next.example"), { status: "ready", origin: "https://next.example" });
  await p.run("c");
  assert.equal(p.requests[1].url, "https://next.example/v1/messages");
  p.network.mock.mockImplementationOnce(async () => new Response("fake-claude-token", { status: 401 }));
  await p.run("d");
  assert.deepEqual(p.events.at(-1), { type: "error", reason: "authFailed" });
  assert.equal(p.network.mock.callCount(), 3);
  assert.doesNotMatch(JSON.stringify([p.logs, p.events]), /fake-claude-token/);
  assert.equal(p.calls.create, 0);
});

test("original mode and other providers retain the helper lifecycle and model check", async t => {
  const p = plugin(t, { connection: "original" });
  await p.run("a");
  assert.deepEqual(p.events.at(-1), { type: "suggest", subscriptionId: p.subscription(), turnId: "a", choices: ["原始路径"] });
  p.agent.provider = "another-provider";
  p.update({ connection: "auto" });
  await p.run("b");
  assert.deepEqual(p.calls, { list: 2, create: 2, archive: 2 });
  p.update({ model: "not-listed" });
  await p.run("c");
  assert.deepEqual(p.events.at(-1), { type: "error", reason: "invalidModel" });
  assert.equal(p.calls.create, 2);
  assert.equal(p.requests.length, 0);
});

test("missing API settings pause prediction until original mode is explicitly selected", async t => {
  const p = plugin(t);
  p.setClaude("");
  await p.run("a");
  assert.deepEqual(p.events.at(-1), { type: "error", reason: "missingConnection" });
  assert.equal(p.requests.length, 0);
  assert.equal(p.calls.create, 0);
  p.update({ connection: "original" });
  await p.run("b");
  assert.equal(p.calls.create, 1);
  assert.equal(p.events.at(-1)?.type, "suggest");
});

test("connection changes and unsubscribe abort requests and discard late suggestions", async t => {
  const p = plugin(t);
  async function interrupt(id: string, cancel: () => void) {
    let release!: () => void;
    const started = new Promise<void>(resolve => { release = resolve; });
    let signal!: AbortSignal;
    p.network.mock.mockImplementationOnce(async (_url: URL, options: RequestInit) => {
      signal = options.signal!;
      release();
      await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
      return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "过期" }] });
    });
    const pending = p.run(id);
    await started;
    cancel();
    assert.ok(signal.aborted);
    await pending;
  }
  await interrupt("a", () => p.update({ connection: "original" }));
  p.update({ connection: "auto" });
  await interrupt("b", p.unsubscribe);
  assert.deepEqual(p.entries("finished").map(e => e.reason), ["settings_changed", "unsubscribed"]);
  assert.ok(!p.events.some(event => event.type === "suggest" || event.type === "error"));
});

test("diagnostics distinguish abstention, filtering, delivery and display without content", async t => {
  const p = plugin(t, { provider: "codex", model: "chosen", candidateCount: 2 });
  for (const text of ["NO_PREDICTION", "批准\n删除文件"]) {
    p.network.mock.mockImplementationOnce(async () => Response.json({ output_text: text }));
    await p.run(text);
  }
  await p.run("private-turn");
  await p.interact("blocked_busy");
  await p.interact("shown");
  const results = p.entries("candidates");
  assert.deepEqual(results.map(e => [e.result, e.count, e.filtered, e.duplicates]), [
    ["no_prediction", 0, 0, 0], ["filtered", 0, 2, 0], ["suggest", 2, 1, 1],
  ]);
  const ids = results.map(e => e.requestId);
  assert.equal(new Set(ids).size, 3);
  for (const event of ["request", "usage", "finished"]) {
    assert.deepEqual(p.entries(event).map(e => e.requestId), ids);
  }
  assert.deepEqual(p.entries("delivered"), [{ requestId: ids[2], subscriptionId: p.subscription() }]);
  assert.deepEqual(p.entries("interaction").map(e => [e.action, e.requestId]),
    [["blocked_busy", ids[2]], ["shown", ids[2]]]);
  p.unsubscribe();
  assert.equal(p.entries("unshown").length, 0);
  assert.doesNotMatch(JSON.stringify(p.logs), /private-turn|fake-|批准|删除文件|建议先测|帮我检查|NO_PREDICTION/);
});

test("diagnostics separate unshown, failed and skipped turns", async t => {
  const p = plugin(t);
  await p.run("a");
  p.network.mock.mockImplementationOnce(async () => new Response("private-error", { status: 429 }));
  await p.run("b");
  await p.run("b");
  p.unsubscribe();
  await p.run("c");
  assert.deepEqual(p.entries("unshown"), [{ requestId: p.entries("request")[0].requestId, reason: "superseded" }]);
  assert.deepEqual(p.entries("failed"), [{ requestId: p.entries("request")[1].requestId, reason: "rateLimited", stage: "request", detail: "http", httpStatus: 429 }]);
  assert.deepEqual(p.entries("skipped").map(e => e.reason), ["duplicate", "no_subscriber"]);
  assert.doesNotMatch(JSON.stringify(p.logs), /private-error/);
});


test("failed requests carry a safe failure category and finished summary", async t => {
  const p = plugin(t);
  p.network.mock.mockImplementationOnce(async () => { throw new Error("private-network-error"); });
  await p.run("a");
  assert.equal(p.entries("failed")[0].detail, "network");
  assert.deepEqual(p.entries("finished").map(e => [e.route, e.result, e.candidateCount]), [
    ["direct", "failed", 0],
  ]);
  assert.doesNotMatch(JSON.stringify(p.logs), /private-network-error/);
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

test("stalled host reads release both slots at the deadline and late returns stay silent", async t => {
  const p = plugin(t);
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  p.subscribe("second");
  p.subscribe("third");
  const stalled = gate();
  const refresh = t.mock.method(p.source, "refresh", () => stalled.wait);
  const running = [p.run("a"), p.run("b", "second")];
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(refresh.mock.callCount(), 2);
  await p.run("c", "third");
  assert.equal(p.entries("skipped")[0].reason, "concurrency_limit");
  t.mock.timers.tick(15_000);
  await Promise.all(running);
  assert.deepEqual(p.entries("finished").map(e => [e.elapsedMs, e.stage, e.reason, e.result]),
    Array(2).fill([15_000, "refresh", "timeout", "aborted"]));
  refresh.mock.restore();
  await p.run("d", "third");
  const count = p.events.length;
  stalled.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.events.length, count);
  assert.equal(p.events.at(-1)?.type, "suggest");
  assert.equal(p.requests.length, 1);
  assert.equal(p.entries("finished").length, 3);
});

test("hook cancellation releases an unresponsive helper and archives a late creation once", async t => {
  const p = plugin(t, { connection: "original" });
  const create = p.paseo.agents.create;
  const stalled = gate();
  const signal = new AbortController();
  const run = t.mock.fn(async () => ({ status: "idle", lastMessage: "late" }));
  p.paseo.agents.create = async () => {
    await stalled.wait;
    return { ...await create(), run };
  };
  const pending = p.run("a", p.agent.id, signal.signal);
  await new Promise(resolve => setImmediate(resolve));
  signal.abort();
  await pending;
  assert.equal(p.entries("finished")[0].reason, "hook_aborted");
  stalled.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.calls.archive, 1);
  assert.equal(run.mock.callCount(), 0);
  assert.equal(p.entries("delivered").length, 0);
});

test("separate display receipts per subscription and ignore stale feedback", async t => {
  const p = plugin(t);
  const other: PredictionEvent[] = [];
  const close = p.subscribe(p.agent.id, other);
  await p.run("first");
  const id = p.subscription();
  const event = other.at(-1);
  assert.ok(event?.type === "suggest" && event.subscriptionId);
  assert.notEqual(event.subscriptionId, id);
  await p.interact("received", id);
  await p.interact("shown", id);
  await p.interact("shown", id);
  await p.interact("blocked_offline", id);
  await p.interact("blocked_busy", event.subscriptionId);
  await p.interact("shown", event.subscriptionId);
  close();
  assert.equal(await p.interact("accepted", event.subscriptionId), false);
  assert.deepEqual(p.entries("interaction").map(e => e.action), ["received", "shown", "blocked_busy", "shown"]);
  assert.deepEqual(p.entries("delivered").map(e => e.subscriptionId), [id, event.subscriptionId]);
  p.unsubscribe();
  assert.equal(p.entries("unshown").length, 0);
});

test("the last accepted rank is compared with edited drafts, without logging text", async t => {
  const p = plugin(t, { candidateCount: 2 });
  await p.run("a");
  const id = p.subscription();
  await p.interact("accepted", id, 0);
  await p.interact("accepted", id, 1);
  await p.before("b");
  const read = p.source.timeline.refetch;
  p.source.timeline.refetch = async () => {
    const page = await read();
    page.entries[0].item.text = "需要多久？能否估计一下";
    return page;
  };
  await p.run("b");
  assert.deepEqual(p.entries("sent"), [{
    requestId: p.entries("request")[0].requestId, result: "extended", subscriptionId: id, rank: 2,
  }]);
  await p.interact("accepted", id);
  await p.before("c");
  p.unsubscribe();
  assert.equal(p.entries("sent")[1].result, "unobserved");
  assert.doesNotMatch(JSON.stringify(p.logs), /能否估计|需要多久/);
});

test("a late aborted request cannot replace or clear a newer suggestion", async t => {
  const p = plugin(t);
  const stalled = gate();
  const started = gate();
  p.network.mock.mockImplementationOnce(async () => {
    started.release();
    await stalled.wait;
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "obsolete" }] });
  });
  const old = p.run("old");
  await started.wait;
  await p.before("new");
  await old;
  await p.run("new");
  const id = p.subscription();
  stalled.release();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(p.subscription(), id);
  assert.equal(p.entries("delivered").length, 1);
  assert.deepEqual(p.entries("finished").map(e => [e.result, e.reason]), [
    ["aborted", "new_turn"], ["suggest", undefined],
  ]);
  assert.deepEqual(p.entries("usage").map(e => e.requestId), [p.entries("request")[1].requestId]);
});

test("concurrent requests completing out of order keep the right usage and delivery IDs", async t => {
  const p = plugin(t);
  const other: PredictionEvent[] = [];
  p.subscribe("other", other);
  const stalled = gate();
  const started = gate();
  p.network.mock.mockImplementationOnce(async () => {
    started.release();
    await stalled.wait;
    return Response.json({ stop_reason: "end_turn", content: [{ type: "text", text: "first" }] });
  });
  const first = p.run("a");
  await started.wait;
  await p.run("b", "other");
  stalled.release();
  await first;
  const ids = p.entries("request").map(e => e.requestId);
  assert.equal(new Set(ids).size, 2);
  for (const name of ["usage", "delivered", "finished"]) {
    assert.deepEqual(p.entries(name).map(e => e.requestId), [ids[1], ids[0]]);
  }
  assert.equal(p.entries("delivered")[1].subscriptionId, p.subscription());
});
