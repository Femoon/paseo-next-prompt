import type { PluginServerContext } from "@getpaseo/plugin/server";
import { gatewayStatus, preferences } from "./shared/settings";
import { createConnections } from "./server/connections";
import { createPipeline } from "./server/pipeline";
import { createWatches } from "./server/watches";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(preferences);
  const connections = createConnections();
  const { watches, dispose } = createWatches(server, settings);
  server.handle(gatewayStatus, connections.status);
  server.addHook("agent.turn.after", createPipeline(watches, settings, connections));
  return dispose;
}
