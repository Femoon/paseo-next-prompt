import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Footer } from "./client/footer";
import { Settings } from "./client/settings";

export default function contribute(client: PluginClientContext) {
  const removeSettings = client.addSettingsScreen({
    id: "prediction", title: "Next Prompt", icon: "Sparkles", Component: Settings,
  });
  const removeFooter = client.addChatFooterItem({
    id: "prediction",
    Component: props => <Footer key={props.agentId} {...props} client={client} />,
  });
  return () => {
    removeFooter();
    removeSettings();
  };
}
