import type { FailureDetail } from "./log";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { parse } from "smol-toml";
import { z } from "zod";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { DirectProvider, gatewayStatus, PredictionProblem } from "../shared/settings";

export class PredictionError extends Error {
  constructor(readonly reason: PredictionProblem, readonly detail?: FailureDetail, readonly httpStatus?: number) {
    super(reason);
  }
}

export interface Connection {
  provider: DirectProvider;
  endpoint: URL;
  headers: Record<string, string>;
}

const codexConfig = z.object({
  model_provider: z.string().optional(),
  profile: z.string().optional(),
  profiles: z.record(z.string(), z.object({ model_provider: z.string().optional() })).optional(),
  model_providers: z.record(z.string(), z.unknown()),
});

const codexProvider = z.object({
  wire_api: z.literal("responses"),
  base_url: z.string(),
  requires_openai_auth: z.literal(false).optional(),
  experimental_bearer_token: z.string().optional(),
  env_key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
});

const claudeConfig = z.object({
  env: z.object({
    ANTHROPIC_BASE_URL: z.string(),
    ANTHROPIC_AUTH_TOKEN: z.string().optional(),
    ANTHROPIC_API_KEY: z.string().optional(),
  }),
});

function endpointFor(provider: DirectProvider, base: string) {
  const url = new URL(base);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) return;
  if (url.username || url.password || url.search || url.hash) return;
  const path = url.pathname.replace(/\/+$/, "");
  if (provider === "codex") {
    url.pathname = path.endsWith("/responses") ? path : path + "/responses";
  } else {
    url.pathname = path.endsWith("/v1/messages") ? path : path.replace(/\/v1$/, "") + "/v1/messages";
  }
  return url;
}

function connection(provider: DirectProvider, base: string, token?: string, apiKey?: string): Connection | undefined {
  const key = (token || apiKey)?.trim();
  if (!key || key.startsWith("$") || !/^[\x21-\x7e]+$/.test(key)) return;
  const endpoint = endpointFor(provider, base);
  if (!endpoint) return;
  const headers: Record<string, string> = token ? { authorization: "Bearer " + key } : { "x-api-key": key };
  return { provider, endpoint, headers };
}

// Read one trusted host configuration. Never combine a workspace URL with a host credential.
function parseConnection(provider: DirectProvider, text: string, env: NodeJS.ProcessEnv) {
  if (provider === "claude") {
    const { env: values } = claudeConfig.parse(JSON.parse(text));
    return connection(provider, values.ANTHROPIC_BASE_URL, values.ANTHROPIC_AUTH_TOKEN, values.ANTHROPIC_API_KEY);
  }
  const config = codexConfig.parse(parse(text));
  const profile = config.profile ? config.profiles?.[config.profile] : undefined;
  if (config.profile && !profile) return;
  const name = profile?.model_provider ?? config.model_provider;
  if (!name) return;
  const selected = codexProvider.parse(config.model_providers[name]);
  const token = selected.env_key ? env[selected.env_key] : selected.experimental_bearer_token;
  return connection(provider, selected.base_url, token);
}

export function createConnections(home = homedir(), env = process.env) {
  const cache = new Map<DirectProvider, { stamp: string; value: Connection }>();
  const origins = new Map<DirectProvider, string>();

  async function load(provider: DirectProvider) {
    const root = provider === "codex" ? env.CODEX_HOME || join(home, ".codex")
      : env.CLAUDE_CONFIG_DIR || join(home, ".claude");
    if (!isAbsolute(root)) return;
    const path = join(root, provider === "codex" ? "config.toml" : "settings.json");
    try {
      const file = await stat(path, { bigint: true });
      if (!file.isFile() || file.size > 2_097_152n) return;
      const stamp = [path, file.dev, file.ino, file.ctimeNs, file.mtimeNs, file.size].join(":");
      const previous = cache.get(provider);
      if (previous?.stamp === stamp) return previous.value;
      cache.delete(provider);
      const value = parseConnection(provider, await readFile(path, "utf8"), env);
      if (!value) return;
      cache.set(provider, { stamp, value });
      if (!origins.has(provider)) origins.set(provider, value.endpoint.origin);
      return value;
    } catch {
      // File errors and parser diagnostics can include credentials. Never forward them.
      cache.delete(provider);
      return;
    }
  }

  return {
    async status({ provider, confirmOrigin }: RpcInput<typeof gatewayStatus>): Promise<RpcOutput<typeof gatewayStatus>> {
      const value = await load(provider);
      if (!value) return { status: "unavailable" };
      const { origin } = value.endpoint;
      // The client can acknowledge only the origin still present in the host file.
      if (confirmOrigin === origin) origins.set(provider, origin);
      return { status: origins.get(provider) === origin ? "ready" : "changed", origin };
    },
    async resolve(provider: DirectProvider) {
      const value = await load(provider);
      if (!value) throw new PredictionError("missingConnection");
      if (value.endpoint.origin !== origins.get(provider)) throw new PredictionError("gatewayChanged");
      return value;
    },
  };
}
