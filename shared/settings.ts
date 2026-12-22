import { defineRpc, defineSettings, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const effects = ["none", "spectrum", "comet", "orbit", "pulse", "sweep", "toolbar"] as const;
export const captions = ["hidden", "predicting", "sentence", "generating", "preparing", "guess", "next", "complete"] as const;

export const maxCandidates = 3;

const schema = z.object({
  effect: z.enum(effects).default("sweep"),
  caption: z.enum(captions).default("generating"),
  candidateCount: z.number().int().min(1).max(maxCandidates).default(1),
  enabled: z.boolean().default(true),
  provider: z.string().default(""),
  model: z.string().default(""),
  effort: z.string().default(""),
});
export type Preferences = z.output<typeof schema>;

export const interaction = defineRpc({
  name: "prediction.interaction",
  input: z.object({
    agentId: z.string(), turnId: z.string(), action: z.enum(["shown", "accepted", "dismissed", "cycled"]),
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

const event = z.discriminatedUnion("type", [
  z.object({ type: z.literal("pending") }),
  z.object({ type: z.literal("clear") }),
  z.object({ type: z.literal("suggest"), choices: z.array(z.string()).min(1).max(maxCandidates), turnId: z.string() }),
  z.object({ type: z.literal("error"), reason: z.string() }),
]);
export type PredictionEvent = z.output<typeof event>;
export const predictions = defineSubscription({
  name: "prediction.watch",
  input: z.object({ agentId: z.string().min(1) }),
  event,
});
