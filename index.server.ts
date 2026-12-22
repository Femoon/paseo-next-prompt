import type { PluginServerContext } from "@getpaseo/plugin/server";
import { interaction, predictions, preferences, type PredictionEvent, type Preferences } from "./shared/settings";
import { predict } from "./server/predict";
import { candidates, predictionInstructions, readContext } from "./server/turn";

type Listener = (event: PredictionEvent) => Promise<void>;
interface Watch {
  listeners: Set<Listener>;
  task?: AbortController;
  lastTurn?: string;
  config?: Preferences;
  offered?: { choices: string[]; shown: boolean; accepted?: number };
  submitted?: { turnId: string; text: string };
}

function publish(watch: Watch, event: PredictionEvent) {
  for (const push of watch.listeners) {
    void push(event).catch(() => console.warn("prediction.delivery_failed"));
  }
}

function invalidate(watch: Watch) {
  watch.offered = undefined;
  watch.task?.abort();
  watch.task = undefined;
  publish(watch, { type: "clear" });
}

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const watches = new Map<string, Watch>();
  let active = 0;
  const unsubscribe = settings.subscribe(state => {
    watches.forEach(watch => {
      const previous = watch.config;
      if (previous && state.status === "ready" && state.values.enabled &&
          previous.provider === state.values.provider && previous.model === state.values.model &&
          previous.candidateCount === state.values.candidateCount && previous.effort === state.values.effort) return;
      invalidate(watch);
    });
  });

  server.handle(interaction, async ({ agentId, turnId, action, index }) => {
    const watch = watches.get(agentId);
    const offer = watch?.offered;
    if (!offer || watch?.lastTurn !== turnId || index >= offer.choices.length) return false;
    if (action === "shown") {
      if (offer.shown) return true;
      offer.shown = true;
    }
    if (action === "accepted") {
      const first = offer.accepted === undefined;
      offer.accepted = index;
      if (!first) return true;
    }
    console.info("prediction.interaction", { action, rank: index + 1, count: offer.choices.length });
    return true;
  });

  server.handle(predictions, ({ agentId }, { push }) => {
    const watch: Watch = watches.get(agentId) ?? { listeners: new Set() };
    watch.listeners.add(push);
    watches.set(agentId, watch);
    return () => {
      watch.listeners.delete(push);
      if (!watch.listeners.size) {
        invalidate(watch);
        watches.delete(agentId);
      }
    };
  });

  async function clear({ agent }: { agent: { id: string } }) {
    const watch = watches.get(agent.id);
    if (watch) invalidate(watch);
  }
  server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    const watch = watches.get(agent.id);
    if (!watch) return;
    const offer = watch.offered;
    watch.submitted = turnId && offer?.accepted !== undefined
      ? { turnId, text: offer.choices[offer.accepted] } : undefined;
    invalidate(watch);
  });
  server.addHook("agent.permission.before", clear);

  server.addHook("agent.turn.after", async ({ agent, turnId, outcome }, { paseo }) => {
    const watch = watches.get(agent.id);
    if (!watch || agent.background || agent.parentAgentId || !turnId || watch.lastTurn === turnId) return;
    invalidate(watch);
    watch.lastTurn = turnId;
    if (outcome.kind !== "completed" || active >= 2) return;
    const task = new AbortController();
    const { signal } = task;
    watch.task = task;
    const timeout = setTimeout(() => {
      if (watch.task === task) invalidate(watch);
    }, 15000);
    const started = Date.now();
    active++;
    try {
      const config = await settings.read();
      if (signal.aborted || config.status !== "ready" || !config.values.enabled) return;
      watch.config = config.values;
      const source = paseo.agents.ref(agent.id);
      await source.refresh();
      if (signal.aborted || source.activeTurn || source.pendingPermissions?.length) return;
      const runtime = source.runtimeInfo;
      const provider = config.values.provider || agent.provider;
      const sameProvider = agent.provider === provider;
      const model = config.values.model || (sameProvider && runtime?.model);
      const followModel = sameProvider && model === runtime?.model;
      const effort = config.values.effort || (followModel && runtime?.thinkingOptionId) || undefined;
      const catalog = await paseo.providers.listModels(provider, { cwd: agent.cwd });
      if (signal.aborted) return;
      const selected = catalog.models?.find(item => item.id === model && item.isSelectable !== false);
      if (!model || !selected || (effort && !selected.thinkingOptions?.some(item => item.id === effort))) {
        watch.task = undefined;
        publish(watch, { type: "error", reason: "Check the prediction model and reasoning effort." });
        return;
      }
      const context = await readContext(source.timeline, turnId, signal);
      if (!context || signal.aborted) return;
      const { prompt, request } = context;
      if (watch.submitted?.turnId === turnId) {
        const text = watch.submitted.text;
        const result = request === text ? "exact" : request.includes(text) ? "extended" : "unmatched";
        console.info("prediction.sent", { result });
        watch.submitted = undefined;
      }
      console.info("prediction.request", { provider, model, effort, route: "shake" });
      publish(watch, { type: "pending" });
      const { candidateCount } = config.values;
      const instructions = predictionInstructions(candidateCount);
      let raw: string;
      if (provider === "codex" || provider === "omp") {
        raw = await predict({ provider, model, effort, instructions }, prompt, signal);
      } else {
        const helper = await paseo.agents.create({
          cwd: agent.cwd, parent: agent.id, background: true, title: "Next Prompt",
          config: {
            provider: provider + "/" + model, thinkingOptionId: effort,
            systemPrompt: instructions, toolPolicy: { preapproved: [], unmatched: "deny" },
          },
        });
        const archive = () => helper.archive().catch(() => console.warn("prediction.archive_failed"));
        const cancel = () => { void archive(); };
        signal.addEventListener("abort", cancel, { once: true });
        try {
          if (signal.aborted) {
            await archive();
            return;
          }
          const result = await helper.run(instructions + "\nConversation JSON:\n" + prompt, { timeoutMs: 15000 });
          if (result.status !== "idle" || !result.lastMessage) return;
          raw = result.lastMessage;
        } finally {
          signal.removeEventListener("abort", cancel);
          if (!signal.aborted) await archive();
        }
      }
      const choices = candidates(raw, candidateCount);
      if (!choices.length || signal.aborted) return;
      watch.task = undefined;
      watch.offered = { choices, shown: false };
      publish(watch, { type: "suggest", turnId, choices });
    } catch {
      if (!signal.aborted) console.warn("prediction.failed");
    } finally {
      active--;
      clearTimeout(timeout);
      if (watch.task === task) {
        watch.task = undefined;
        publish(watch, { type: "clear" });
      }
      console.info("prediction.finished", { elapsedMs: Date.now() - started, aborted: signal.aborted });
    }
  });

  return () => {
    unsubscribe();
    watches.forEach(invalidate);
    watches.clear();
  };
}
