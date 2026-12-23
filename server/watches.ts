import { randomUUID } from "node:crypto";
import type { PluginServerContext, PluginSettings } from "@getpaseo/plugin/server";
import { interaction, predictions, type PredictionEvent, type Preferences, type preferences } from "../shared/settings";
import { logPrediction, type Cancellation } from "./log";

type Listener = (event: PredictionEvent) => Promise<void>;
type Selection = { index: number; subscriptionId: string };
type Offer = {
  requestId: string;
  choices: string[];
  received: Set<string>;
  shown: Set<string>;
  accepted?: Selection;
};
export interface Watch {
  listeners: Map<string, Listener>;
  task?: { requestId: string; abort(reason: Cancellation): void };
  lastTurn?: string;
  config?: Preferences;
  offered?: Offer;
  submitted?: Selection & { requestId: string; turnId: string; text: string };
}

export function publish(watch: Watch, event: PredictionEvent, requestId: string) {
  for (const [subscriptionId, push] of watch.listeners) {
    const message = event.type === "suggest" ? { ...event, subscriptionId } : event;
    void push(message).then(() => {
      if (event.type === "suggest") logPrediction("delivered", { requestId, subscriptionId });
    }).catch(() => logPrediction("delivery_failed", { requestId, subscriptionId, type: event.type }));
  }
}

export function offerChoices(watch: Watch, turnId: string, requestId: string, choices: string[]) {
  watch.offered = { requestId, choices, shown: new Set(), received: new Set() };
  publish(watch, { type: "suggest", turnId, choices }, requestId);
}

export function invalidate(watch: Watch, reason: Cancellation) {
  const requestId = watch.offered?.requestId ?? watch.task?.requestId;
  if (watch.offered && !watch.offered.shown.size) {
    logPrediction("unshown", { requestId: watch.offered.requestId, reason });
  }
  watch.offered = undefined;
  watch.task?.abort(reason);
  watch.task = undefined;
  // Clear any previous error banner even when no job is active.
  publish(watch, { type: "clear" }, requestId ?? randomUUID());
}

export function recordSubmission(watch: Watch, turnId: string, request?: string) {
  const submission = watch.submitted;
  if (submission?.turnId !== turnId) return;
  const { requestId, text, index, subscriptionId } = submission;
  const result = request === undefined ? "unobserved" : request === text ? "exact"
    : request.includes(text) ? "extended" : "unmatched";
  logPrediction("sent", { requestId, subscriptionId, rank: index + 1, result });
  watch.submitted = undefined;
}

export function createWatches(server: PluginServerContext, settings: PluginSettings<typeof preferences.schema>) {
  const watches = new Map<string, Watch>();
  const unsubscribe = settings.subscribe(state => {
    watches.forEach(watch => {
      const previous = watch.config;
      if (previous && state.status === "ready" && state.values.enabled &&
          previous.connection === state.values.connection &&
          previous.provider === state.values.provider && previous.model === state.values.model &&
          previous.candidateCount === state.values.candidateCount && previous.effort === state.values.effort) return;
      invalidate(watch, "settings_changed");
    });
  });

  server.handle(interaction, async ({ agentId, turnId, action, index, subscriptionId }) => {
    const watch = watches.get(agentId);
    const offer = watch?.offered;
    if (!watch || !offer || watch.lastTurn !== turnId || index >= offer.choices.length) return false;
    // Legacy clients omit their ID. Attribute only when there is a single listener.
    const id = subscriptionId ?? (watch.listeners.size === 1 ? watch.listeners.keys().next().value : undefined);
    if (!id || !watch.listeners.has(id)) return false;
    if (action === "received" || action === "shown") {
      if (offer[action].has(id)) return true;
      offer[action].add(id);
    }
    if (action.startsWith("blocked_") && offer.shown.has(id)) return true;
    if (action === "accepted") {
      if (offer.accepted?.index === index && offer.accepted.subscriptionId === id) return true;
      offer.accepted = { index, subscriptionId: id };
    }
    logPrediction("interaction", {
      requestId: offer.requestId, subscriptionId: id, action, rank: index + 1, count: offer.choices.length,
    });
    return true;
  });

  server.handle(predictions, ({ agentId }, { push }) => {
    const watch: Watch = watches.get(agentId) ?? { listeners: new Map() };
    const id = randomUUID();
    watch.listeners.set(id, push);
    watches.set(agentId, watch);
    return () => {
      watch.listeners.delete(id);
      if (!watch.listeners.size) {
        invalidate(watch, "unsubscribed");
        if (watch.submitted) recordSubmission(watch, watch.submitted.turnId);
        watches.delete(agentId);
      }
    };
  });

  server.addHook("agent.turn.before", async ({ agent, turnId }) => {
    const watch = watches.get(agent.id);
    if (!watch) return;
    if (watch.submitted) recordSubmission(watch, watch.submitted.turnId);
    const offer = watch.offered;
    if (turnId && offer?.accepted) {
      watch.submitted = {
        ...offer.accepted, requestId: offer.requestId, turnId, text: offer.choices[offer.accepted.index],
      };
    }
    invalidate(watch, "new_turn");
  });
  server.addHook("agent.permission.before", async ({ agent }) => {
    const watch = watches.get(agent.id);
    if (watch) invalidate(watch, "permission");
  });

  return {
    watches,
    dispose() {
      unsubscribe();
      watches.forEach(watch => invalidate(watch, "shutdown"));
      watches.clear();
    },
  };
}
