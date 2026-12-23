import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createConnections } from "../server/connections";
import { gatewayStatus, preferences } from "../shared/settings";

function fixture(t: TestContext, env: NodeJS.ProcessEnv = {}) {
  const home = mkdtempSync(join(tmpdir(), "next-prompt-config-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const codex = env.CODEX_HOME ?? join(home, ".codex");
  const claude = env.CLAUDE_CONFIG_DIR ?? join(home, ".claude");
  mkdirSync(codex);
  mkdirSync(claude);
  return {
    connections: createConnections(home, env),
    codex(text: string) {
      writeFileSync(join(codex, "new.toml"), text);
      renameSync(join(codex, "new.toml"), join(codex, "config.toml"));
    },
    claude(env: Record<string, string>) {
      writeFileSync(join(claude, "settings.json"), JSON.stringify({ env }));
    },
  };
}

function config(base: string, credential = 'experimental_bearer_token = "local-test-only"') {
  return [
    'model_provider = "my.gateway"', '[model_providers."my.gateway"]',
    'name = "Test"', 'wire_api = "responses"', 'requires_openai_auth = false',
    "base_url = " + JSON.stringify(base), credential,
  ].join("\n");
}

test("old settings still select the same model and default to automatic routing", () => {
  const values = preferences.schema.parse({ provider: "codex", model: "example", effort: "low" });
  assert.equal(values.provider, "codex");
  assert.equal(values.model, "example");
  assert.equal(values.effort, "low");
  assert.equal(values.connection, "auto");
  assert.equal(preferences.schema.parse({}).provider, "");
});

test("Codex parses quoted TOML keys and pins only the origin, never sharing credentials or path", async t => {
  const { codex, connections } = fixture(t);
  codex(config("https://one.example/custom/v1/"));
  const status = await connections.status({ provider: "codex" });
  assert.deepEqual(status, { status: "ready", origin: "https://one.example" });
  assert.deepEqual(gatewayStatus.output.parse(status), status);
  const first = await connections.resolve("codex");
  assert.equal(first.endpoint.href, "https://one.example/custom/v1/responses");
  assert.equal(first.headers.authorization, "Bearer local-test-only");
  codex(config("https://one.example/other/v1/responses", 'experimental_bearer_token = "rotated"'));
  const next = await connections.resolve("codex");
  assert.equal(next.headers.authorization, "Bearer rotated");
  assert.equal(next.endpoint.pathname, "/other/v1/responses");
  codex(config("https://two.example/v1"));
  await assert.rejects(connections.resolve("codex"), { reason: "gatewayChanged" });
  const stale = await connections.status({ provider: "codex", confirmOrigin: "https://one.example" });
  assert.deepEqual(stale, { status: "changed", origin: "https://two.example" });
  await assert.rejects(connections.resolve("codex"), { reason: "gatewayChanged" });
  await connections.status({ provider: "codex", confirmOrigin: stale.origin });
  assert.equal((await connections.resolve("codex")).endpoint.host, "two.example");
});

test("Codex respects selected profiles and explicit environment references", async t => {
  const { connections, codex } = fixture(t, { EXAMPLE_TOKEN: "profile-key" });
  codex([
    'profile = "fast"', 'model_provider = "other"', '[profiles.fast]', 'model_provider = "internal"',
    '[model_providers.internal]', 'wire_api = "responses"', 'env_key = "EXAMPLE_TOKEN"',
    'base_url = "http://127.0.0.1:5678/v1"',
  ].join("\n"));
  const result = await connections.resolve("codex");
  assert.equal(result.headers.authorization, "Bearer profile-key");
  assert.equal(result.endpoint.href, "http://127.0.0.1:5678/v1/responses");
});

test("missing, malformed or unsupported host configurations fail closed even after a good read", async t => {
  const { connections, codex } = fixture(t);
  await assert.rejects(connections.resolve("codex"), { reason: "missingConnection" });
  codex(config("https://one.example/v1"));
  await connections.resolve("codex");
  for (const entry of [
    'invalid = "local-test-only', config("https://one.example", ""),
    config("https://one.example", 'env_key = "MISSING"'),
    config("https://one.example").replace("responses", "chat"),
    config("https://one.example").replace("false", "true"),
    config("http://one.example"), config("file:///example"), config("https://example.com?credential=test"),
    config("https://user:pass@one.example/v1"), config("https://one.example#private"),
  ]) {
    codex(entry);
    assert.deepEqual(await connections.status({ provider: "codex" }), { status: "unavailable" });
    await assert.rejects(connections.resolve("codex"), { reason: "missingConnection", message: "missingConnection" });
  }
});

test("Claude uses the matching auth header and appends the Messages path exactly once", async t => {
  const { connections, claude } = fixture(t);
  claude({ ANTHROPIC_BASE_URL: "https://abc.example/proxy/", ANTHROPIC_AUTH_TOKEN: "token" });
  const viaToken = await connections.resolve("claude");
  assert.equal(viaToken.endpoint.href, "https://abc.example/proxy/v1/messages");
  assert.deepEqual(viaToken.headers, { authorization: "Bearer token" });
  claude({ ANTHROPIC_BASE_URL: "https://abc.example/proxy/v1", ANTHROPIC_API_KEY: "key" });
  const viaKey = await connections.resolve("claude");
  assert.equal(viaKey.endpoint.href, viaToken.endpoint.href);
  assert.deepEqual(viaKey.headers, { "x-api-key": "key" });
  claude({ ANTHROPIC_AUTH_TOKEN: "token" });
  await assert.rejects(connections.resolve("claude"), { reason: "missingConnection" });
});
