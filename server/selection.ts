import type { PluginHookAgent, PluginHookContext } from "@getpaseo/plugin/server";
import { supportsDirect, type Preferences } from "../shared/settings";
import { PredictionError } from "./connections";

type Paseo = PluginHookContext["paseo"];
type Runtime = ReturnType<Paseo["agents"]["ref"]>["runtimeInfo"];

export function createSelector() {
  const effortSupport = new Map<string, { at: number; low: boolean }>();
  return async function select(
    values: Preferences, agent: PluginHookAgent, runtime: Runtime, paseo: Paseo, signal: AbortSignal,
  ) {
    const provider = values.provider || agent.provider;
    const sameProvider = agent.provider === provider;
    const model = values.model || (sameProvider && runtime?.model);
    const followModel = sameProvider && model === runtime?.model;
    if (!model) throw new PredictionError("invalidModel");
    const direct = values.connection === "auto" && supportsDirect(provider) ? provider : undefined;
    // Predictions are short; cap the session's reasoning effort at low unless the user overrode it.
    let effort = values.effort || (followModel && runtime?.thinkingOptionId ? "low" : undefined);
    // The picker/runtime already supplies the model ID. Direct requests need no per-turn catalog probe.
    if (!direct) {
      const catalog = await paseo.providers.listModels(provider, { cwd: agent.cwd });
      if (signal.aborted) return;
      const selected = catalog.models?.find(item => item.id === model && item.isSelectable !== false);
      if (!selected) throw new PredictionError("invalidModel");
      if (effort && !selected.thinkingOptions?.some(item => item.id === effort)) {
        // Only an explicit user choice is worth reporting as an invalid model.
        if (values.effort) throw new PredictionError("invalidModel");
        effort = undefined;
      }
    } else if (!effort && !followModel) {
      // Explicit model with automatic effort: use low only when the cached catalog reports support.
      const key = provider + "/" + model;
      const cached = effortSupport.get(key);
      let low = cached && Date.now() - cached.at < 300_000 ? cached.low : undefined;
      if (low === undefined) {
        try {
          const catalog = await paseo.providers.listModels(provider, { cwd: agent.cwd });
          const item = catalog.models?.find(entry => entry.id === model && entry.isSelectable !== false);
          low = !!item?.thinkingOptions?.some(option => option.id === "low");
        } catch {
          low = false;
        }
        if (signal.aborted) return;
        effortSupport.set(key, { at: Date.now(), low });
      }
      if (signal.aborted) return;
      if (low) effort = "low";
    }
    return { provider, model, effort, direct };
  };
}
