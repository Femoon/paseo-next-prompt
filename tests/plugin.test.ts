import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { gatewayStatus, predictions, preferences, type PredictionEvent, type Preferences } from "../shared/settings";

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
  const unsubscribe = handlers.get(predictions.name)!({ agentId: agent.id }, {
    async push(event: PredictionEvent) { events.push(predictions.event.parse(event)); },
  }) as () => void;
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
    calls, logs, events, requests, network, agent, setClaude, unsubscribe,
    gateway: (confirmOrigin?: string) => handlers.get(gatewayStatus.name)!({ provider: "claude", confirmOrigin }),
    update(patch: Partial<Preferences>) {
      settings = { ...settings, values: preferences.schema.parse({ ...settings.values, ...patch }) };
      notify(settings);
    },
    async run(id: string) {
      turnId = id;
      await handlers.get("agent.turn.after")!({ agent, turnId, outcome: { kind: "completed" } }, { paseo });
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
  assert.deepEqual(p.events.at(-1), { type: "suggest", turnId: "first", choices: ["建议先测哪一步？"] });
  p.update({ provider: "codex", model: "chosen", effort: "medium", candidateCount: 2 });
  assert.equal(p.events.at(-1)?.type, "clear");
  await p.run("second");
  assert.equal(p.requests[1].url, "https://codex.example/v1/responses");
  assert.equal(p.requests[1].body.model, "chosen");
  assert.deepEqual(p.requests[1].body.reasoning, { effort: "medium" });
  assert.deepEqual(p.events.at(-1), { type: "suggest", turnId: "second", choices: ["建议先测哪一步？", "需要多久？"] });
  assert.deepEqual(p.calls, { list: 0, create: 0, archive: 0 });
  assert.doesNotMatch(JSON.stringify([p.logs, p.events, await p.gateway()]), /fake-|帮我检查性能/);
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
  assert.deepEqual(p.events.at(-1), { type: "suggest", turnId: "a", choices: ["原始路径"] });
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
  assert.ok(!p.events.some(event => event.type === "suggest" || event.type === "error"));
});
