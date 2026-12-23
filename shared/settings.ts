import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const effects = ["none", "spectrum", "comet", "orbit", "pulse", "sweep", "toolbar"] as const;
export const captions = ["hidden", "predicting", "sentence", "generating", "preparing", "guess", "next", "complete"] as const;

export const maxCandidates = 3;
export const directProviders = ["codex", "claude"] as const;
export type DirectProvider = typeof directProviders[number];

export function supportsDirect(provider: string): provider is DirectProvider {
  return directProviders.some(id => id === provider);
}

const schema = z.object({
  effect: z.enum(effects).default("sweep"),
  caption: z.enum(captions).default("generating"),
  candidateCount: z.number().int().min(1).max(maxCandidates).default(1),
  enabled: z.boolean().default(true),
  connection: z.enum(["auto", "original"]).default("auto"),
  provider: z.string().default(""),
  model: z.string().default(""),
  effort: z.string().default(""),
});
export type Preferences = z.output<typeof schema>;

const action = z.enum(["received", "shown", "accepted", "dismissed", "cycled", "blocked_draft", "blocked_busy", "blocked_offline"]);
export type InteractionAction = z.infer<typeof action>;
const subscriptionId = z.string().uuid().optional();

export const interaction = defineRpc({
  name: "prediction.interaction",
  input: z.object({
    agentId: z.string(), turnId: z.string(), action, subscriptionId,
    index: z.number().int().min(0).max(maxCandidates - 1),
  }),
  output: z.boolean(),
});

export const preferences = defineSettings({
  id: "prediction",
  scope: "host",
  version: 1,
  schema,
});

// The endpoint, path and authorization headers stay in the plugin process.
export const gatewayStatus = defineRpc({
  name: "prediction.gateway",
  input: z.object({
    provider: z.enum(directProviders),
    confirmOrigin: z.string().max(512).optional(),
  }),
  output: z.object({
    status: z.enum(["ready", "unavailable", "changed"]),
    origin: z.string().optional(),
  }),
});

const problem = z.enum(["invalidModel", "missingConnection", "gatewayChanged", "authFailed", "rateLimited", "directFailed"]);
export type PredictionProblem = z.infer<typeof problem>;

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pending") }),
  z.object({ type: z.literal("clear") }),
  z.object({ type: z.literal("suggest"), subscriptionId, choices: z.array(z.string()).min(1).max(maxCandidates), turnId: z.string() }),
  z.object({ type: z.literal("error"), reason: problem }),
]);
export type PredictionEvent = z.output<typeof event>;
export const predictions = defineSubscription({
  name: "prediction.watch",
  input: z.object({ agentId: z.string().min(1) }),
  event,
});
