import type { InteractionAction, PredictionEvent, PredictionProblem } from "../shared/settings";

export type FailureDetail = "network" | "http" | "invalid_json" | "invalid_response" | "stream_interrupted"
  | "too_large" | "incomplete" | "refusal" | "tool" | "empty" | "gateway_error" | "unsafe_output";
export type Stage = "settings" | "refresh" | "selection" | "context" | "connection" | "request" | "archive" | "filter";
export type Route = "direct" | "original";
export type CandidateResult = "no_prediction" | "suggest" | "filtered" | "empty";
export type Cancellation = "timeout" | "shutdown" | "unsubscribed" | "new_turn" | "superseded" | "permission" | "settings_changed" | "hook_aborted";
export type Skip = "background" | "child" | "no_subscriber" | "missing_turn" | "duplicate" | "incomplete"
  | "concurrency_limit" | "settings_unavailable" | "disabled" | "active_turn" | "permission" | "no_context" | "helper_no_result";
type Failure = { reason: PredictionProblem | "unexpected"; detail?: FailureDetail; httpStatus?: number };
type Events = {
  request: { provider: string; model: string; effort?: string; route: Route; contextMs: number; prepareMs: number };
  usage: {
    provider: string; headersMs?: number; firstTextMs?: number; requestMs?: number;
    inputTokens?: number; outputTokens?: number; cachedInputTokens?: number; cacheWriteInputTokens?: number;
  };
  candidates: { result: CandidateResult; count: number; filtered: number; duplicates: number };
  skipped: { reason: Skip };
  failed: Failure & { stage: Stage };
  finished: {
    result: CandidateResult | "failed" | "skipped" | "aborted"; route?: Route; stage: Stage;
    elapsedMs: number; candidateCount: number; aborted: boolean; reason?: Cancellation | Skip | Failure["reason"];
  };
  delivered: { subscriptionId: string };
  delivery_failed: { subscriptionId: string; type: PredictionEvent["type"] };
  archive_failed: {};
  interaction: { subscriptionId: string; action: InteractionAction; rank: number; count: number };
  unshown: { reason: Cancellation };
  sent: { result: "exact" | "extended" | "unmatched" | "unobserved"; rank: number; subscriptionId: string };
};

// Keep each event on one line. Only pass explicit fields, never SDK objects or error messages.
export function logPrediction<K extends keyof Events>(event: K, fields: Events[K] & { requestId: string }) {
  const line = "prediction." + event + " " + JSON.stringify(fields);
  if (event === "failed" || event.endsWith("_failed")) console.warn(line);
  else console.info(line);
}
