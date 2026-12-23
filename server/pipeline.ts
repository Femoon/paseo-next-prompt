import { randomUUID } from "node:crypto";
import type { PluginHookContext, PluginHookEvents, PluginSettings } from "@getpaseo/plugin/server";
import { createSelector } from "./selection";
import type { preferences } from "../shared/settings";
import { PredictionError, type createConnections } from "./connections";
import { predictDirect } from "./direct";
import { predict } from "./predict";
import { candidates, predictionInstructions, readContext } from "./turn";
import { logPrediction, type Cancellation, type CandidateResult, type Route, type Skip, type Stage } from "./log";
import { invalidate, offerChoices, publish, recordSubmission, type Watch } from "./watches";

const timeoutMs = 15_000;
type Output = Omit<ReturnType<typeof candidates>, "declined"> & { result: CandidateResult };

export function createPipeline(
  watches: Map<string, Watch>,
  settings: PluginSettings<typeof preferences.schema>,
  connections: ReturnType<typeof createConnections>,
) {
  const select = createSelector();
  let active = 0;

  return async function after(
    { agent, turnId, outcome }: PluginHookEvents["agent.turn.after"],
    { paseo, signal: hookSignal }: PluginHookContext,
  ) {
    const watch = watches.get(agent.id);
    const requestId = randomUUID();
    const skip = (reason: Skip) => logPrediction("skipped", { requestId, reason });
    if (agent.background) return skip("background");
    if (agent.parentAgentId) return skip("child");
    if (!watch) return skip("no_subscriber");
    if (!turnId) return skip("missing_turn");
    if (watch.lastTurn === turnId) return skip("duplicate");
    invalidate(watch, "superseded");
    watch.lastTurn = turnId;
    if (outcome.kind !== "completed" || active >= 2) {
      recordSubmission(watch, turnId);
      return skip(outcome.kind !== "completed" ? "incomplete" : "concurrency_limit");
    }

    const started = Date.now();
    const controller = new AbortController();
    const { signal } = controller;
    let stage: Stage = "settings";
    let route: Route | undefined;
    let abortReason: Cancellation | undefined;
    const task = {
      requestId,
      abort(reason: Cancellation) {
        if (signal.aborted) return;
        abortReason = reason;
        controller.abort();
      },
    };
    watch.task = task;
    const stop = () => task.abort("hook_aborted");
    const timeout = setTimeout(() => task.abort("timeout"), timeoutMs);
    const cancelled = new Promise<undefined>(resolve => {
      signal.addEventListener("abort", () => resolve(undefined), { once: true });
    });
    hookSignal?.addEventListener("abort", stop, { once: true });
    if (hookSignal?.aborted) stop();

    const run = async (): Promise<Output | Skip | undefined> => {
      if (signal.aborted) return;
      const config = await settings.read();
      if (signal.aborted) return;
      if (config.status !== "ready") return "settings_unavailable";
      if (!config.values.enabled) return "disabled";
      watch.config = config.values;
      stage = "refresh";
      const source = paseo.agents.ref(agent.id);
      await source.refresh();
      if (signal.aborted) return;
      if (source.activeTurn) return "active_turn";
      if (source.pendingPermissions?.length) return "permission";
      stage = "selection";
      const selected = await select(config.values, agent, source.runtimeInfo, paseo, signal);
      if (!selected || signal.aborted) return;
      const { provider, model, effort, direct } = selected;
      const contextStart = Date.now();
      stage = "context";
      route = direct ? "direct" : "original";
      const context = await readContext(source.timeline, turnId, signal, route);
      if (signal.aborted) return;
      if (!context) return "no_context";
      const { prompt, request } = context;
      recordSubmission(watch, turnId, request);
      const contextMs = Date.now() - contextStart;
      stage = "connection";
      const connection = direct ? await connections.resolve(direct) : undefined;
      if (signal.aborted) return;
      stage = "request";
      logPrediction("request", {
        requestId,
        provider, model, effort, route, contextMs, prepareMs: Date.now() - started,
      });
      publish(watch, { type: "pending" }, requestId);
      const { candidateCount } = config.values;
      const instructions = predictionInstructions(candidateCount);
      let raw: string;
      if (connection) {
        raw = await predictDirect(connection, { requestId, model, effort, instructions, prompt, candidateCount }, signal);
      } else if (provider === "codex" || provider === "omp") {
        raw = await predict({ requestId, provider, model, effort, instructions }, prompt, signal);
      } else {
        const helper = await paseo.agents.create({
          cwd: agent.cwd, parent: agent.id, background: true, title: "Next Prompt",
          config: {
            provider: provider + "/" + model, thinkingOptionId: effort,
            systemPrompt: instructions, toolPolicy: { preapproved: [], unmatched: "deny" },
          },
        });
        const archive = () => helper.archive().catch(() => logPrediction("archive_failed", { requestId }));
        const cancel = () => { void archive(); };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          if (signal.aborted) {
            await archive();
            return;
          }
          const result = await helper.run(instructions + "\nConversation JSON:\n" + prompt, {
            timeoutMs: Math.max(1, started + timeoutMs - Date.now()),
          });
          if (signal.aborted) return;
          if (result.status !== "idle" || !result.lastMessage) return "helper_no_result";
          raw = result.lastMessage;
        } finally {
          signal.removeEventListener("abort", cancel);
          if (!signal.aborted) {
            stage = "archive";
            await archive();
            stage = "request";
          }
        }
      }
      if (signal.aborted) return;
      stage = "filter";
      const { choices, filtered, duplicates, declined } = candidates(raw, candidateCount);
      const result = declined ? "no_prediction" : choices.length ? "suggest" : filtered ? "filtered" : "empty";
      return { result, choices, filtered, duplicates };
    };

    // Host RPCs may ignore abort. Only this race owns the slot and can publish a result.
    active++;
    let result: CandidateResult | "failed" | "skipped" | "aborted" = "aborted";
    let reason: Skip | PredictionError["reason"] | "unexpected" | undefined;
    let candidateCount = 0;
    try {
      const output = await Promise.race([run(), cancelled]);
      if (signal.aborted || !output) return;
      if (typeof output === "string") {
        result = "skipped";
        reason = output;
        return skip(output);
      }
      result = output.result;
      candidateCount = output.choices.length;
      logPrediction("candidates", {
        requestId, result, count: candidateCount, filtered: output.filtered, duplicates: output.duplicates,
      });
      if (candidateCount) {
        watch.task = undefined;
        offerChoices(watch, turnId, requestId, output.choices);
      }
    } catch (error) {
      if (signal.aborted) return;
      result = "failed";
      const failure = error instanceof PredictionError ? error : undefined;
      reason = failure?.reason ?? "unexpected";
      logPrediction("failed", { requestId, stage, reason, detail: failure?.detail, httpStatus: failure?.httpStatus });
      if (failure) {
        watch.task = undefined;
        publish(watch, { type: "error", reason: failure.reason }, requestId);
      }
    } finally {
      clearTimeout(timeout);
      hookSignal?.removeEventListener("abort", stop);
      active--;
      recordSubmission(watch, turnId);
      if (watch.task === task) {
        watch.task = undefined;
        publish(watch, { type: "clear" }, requestId);
      }
      logPrediction("finished", {
        requestId, route, stage, result, candidateCount, elapsedMs: Date.now() - started,
        aborted: signal.aborted, reason: abortReason ?? reason,
      });
    }
  };
}
