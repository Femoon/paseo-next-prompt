import { logPrediction } from "./log";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

// CLI events are untyped. Only numeric counters may reach diagnostics.
function tokens(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export interface Selection {
  requestId: string;
  provider: "codex" | "omp";
  model: string;
  effort?: string;
  instructions: string;
}

export async function predict(selection: Selection, prompt: string, signal: AbortSignal) {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-prediction-"));
  try {
    if (signal.aborted) return "";
    prompt = "Conversation JSON:\n" + prompt + "\nPredict now.";
    return selection.provider === "omp"
      ? await runOmp(selection, prompt, cwd, signal)
      : await runCodex(selection, prompt, cwd, signal);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

function runOmp({ requestId, model, effort, instructions }: Selection, prompt: string, cwd: string, signal: AbortSignal) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn("omp", [
      "--print", "--mode", "json", "--max-time", "15", "--no-session", "--no-tools", "--no-title", "--no-context-files",
      "--no-skills", "--no-rules", "--no-extensions", "--no-prewalk", "--hide-thinking",
      "--system-prompt", instructions, "--model", model,
      ...(effort ? ["--thinking", effort] : []),
    ], { cwd, signal, stdio: ["pipe", "pipe", "ignore"] });
    let text: string | undefined;
    child.on("error", reject);
    child.stdin.on("error", reject);
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      try {
        const event = JSON.parse(line);
        if (signal.aborted) return;
        if (event.type === "tool_execution_start" || event.type === "tool_execution_end") throw new Error();
        if (event.type !== "turn_end") return;
        const { usage, content, model: actualModel, provider } = event.message;
        if (text !== undefined || event.message.stopReason !== "stop" || event.toolResults.length ||
            (model !== actualModel && model !== provider + "/" + actualModel)) {
          throw new Error("Unexpected OMP turn");
        }
        const input = tokens(usage?.input);
        const cacheRead = tokens(usage?.cacheRead);
        const cacheWrite = tokens(usage?.cacheWrite);
        logPrediction("usage", {
          requestId, provider: "omp",
          inputTokens: input === undefined ? undefined : input + (cacheRead ?? 0) + (cacheWrite ?? 0),
          cachedInputTokens: cacheRead,
          cacheWriteInputTokens: cacheWrite, outputTokens: tokens(usage?.output),
        });
        text = "";
        for (const block of content) {
          if (block.type !== "text" && block.type !== "thinking") throw new Error();
          if (block.type === "text") text += block.text;
        }
      } catch {
        child.kill();
        reject(new Error("Invalid OMP response"));
      }
    });
    child.on("close", code => code === 0 && text !== undefined ? resolve(text) : reject(new Error("omp failed")));
    child.stdin.end(prompt);
  });
}

async function runCodex({ requestId, model, effort, instructions }: Selection, prompt: string, cwd: string, signal: AbortSignal) {
  const child = spawn("codex", ["app-server"], { cwd, signal, stdio: ["pipe", "pipe", "ignore"] });
  const lines = createInterface({ input: child.stdout });
  child.on("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  function request(id: number, method: string, params: object) {
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  }
  let answer = "";
  try {
    request(1, "initialize", {
      clientInfo: { name: "paseo_prediction", version: "1" },
      capabilities: { experimentalApi: true },
    });
    for await (const line of lines) {
      if (signal.aborted) return "";
      const { id, method, params, result, error } = JSON.parse(line);
      if (error || (method && id != null)) throw new Error("Codex request refused");
      if (id === 1) {
        child.stdin.write('{"method":"initialized"}\n');
        request(2, "config/read", {});
      } else if (id === 2) {
        const servers = Object.keys(result.config.mcp_servers ?? {});
        request(3, "thread/start", {
          model, ephemeral: true, environments: [], sandbox: "read-only",
          approvalPolicy: "never", baseInstructions: instructions, developerInstructions: instructions,
          config: {
            web_search: "disabled", project_doc_max_bytes: 0,
            "features.shell_tool": false, "features.multi_agent": false,
            "features.multi_agent_v2": false, "features.apps": false,
            "features.hooks": false, "features.plugins": false,
            "features.memories": false, "memories.use_memories": false,
            mcp_servers: Object.fromEntries(servers.map(name => [name, { enabled: false }])),
          },
        });
      } else if (id === 3) {
        if (result.model !== model) throw new Error("Model mismatch");
        request(4, "turn/start", {
          threadId: result.thread.id, environments: [], effort,
          input: [{ type: "text", text: prompt }],
        });
      } else if (method === "item/started" || method === "item/completed") {
        if (!["userMessage", "agentMessage", "reasoning"].includes(params.item.type)) {
          throw new Error("Unexpected action");
        }
        if (method === "item/completed" && params.item.type === "agentMessage") answer = params.item.text;
      } else if (method === "thread/tokenUsage/updated") {
        const { inputTokens, cachedInputTokens, cacheWriteInputTokens, outputTokens } = params.tokenUsage.last;
        logPrediction("usage", {
          requestId, provider: "codex", inputTokens: tokens(inputTokens), cachedInputTokens: tokens(cachedInputTokens),
          cacheWriteInputTokens: tokens(cacheWriteInputTokens), outputTokens: tokens(outputTokens),
        });
      } else if (method === "turn/completed") {
        if (params.turn.status !== "completed") throw new Error("Codex turn failed");
        return answer;
      }
    }
    throw new Error("Codex unavailable");
  } finally {
    lines.close();
    child.stdin.end();
    child.kill();
  }
}
