import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { predict } from "../server/predict";

test("CLI usage is correlated and numeric only, OMP rejects incomplete and tool turns",
  { skip: process.platform === "win32" }, async t => {
    const directory = mkdtempSync(join(tmpdir(), "prediction-cli-"));
    const path = process.env.PATH;
    t.after(() => {
      process.env.PATH = path;
      rmSync(directory, { recursive: true, force: true });
    });
    process.env.PATH = directory;
    const logs: string[] = [];
    t.mock.method(console, "info", (line: string) => logs.push(line));
    const cli = (provider: "codex" | "omp", events: unknown[]) => {
      const lines = events.map(e => JSON.stringify(e)).join("\n") + "\n";
      writeFileSync(join(directory, provider), "#!" + process.execPath + "\n" +
        "process.stdin.resume(); process.stdout.write(" + JSON.stringify(lines) + ");\n", { mode: 0o700 });
      return predict({ requestId: "test-" + provider, provider, model: "test", instructions: "" },
        "private-prompt", new AbortController().signal);
    };
    const turn = (stopReason: string, type = "text") => ({
      type: "turn_end", toolResults: [], message: {
        stopReason, model: "test", content: [{ type, text: "answer" }],
        usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 0 },
      },
    });
    const [omp, codex] = await Promise.all([
      cli("omp", [turn("stop")]),
      cli("codex", [
        { method: "thread/tokenUsage/updated", params: { tokenUsage: { last: { inputTokens: "private", outputTokens: 7 } } } },
        { method: "item/completed", params: { item: { type: "agentMessage", text: "answer" } } },
        { method: "turn/completed", params: { turn: { status: "completed" } } },
      ]),
    ]);
    assert.deepEqual([omp, codex], ["answer", "answer"]);
    assert.equal(logs.length, 2);
    assert.doesNotMatch(logs.join(""), /private|answer/);
    const usage = logs.map(line => JSON.parse(line.slice("prediction.usage ".length)));
    assert.equal(usage.find(entry => entry.requestId === "test-codex").outputTokens, 7);
    assert.equal(usage.find(entry => entry.requestId === "test-omp").inputTokens, 4);
    for (const event of [turn("length"), turn("error"), turn("stop", "toolCall")]) {
      await assert.rejects(cli("omp", [event]));
    }
  });
